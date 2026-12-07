import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import type { Principal } from './access.js';
import { config, header, object, text, uuid, type AdminRequest } from './admin-http.js';
import { audit, session } from './admin-session.js';
import { requireBusiness } from './admin-business-policy.js';
import { CloudTicketStore, digest } from './cloud-ticket-store.js';
import type { SqlExecutor } from './database.service.js';
import { checkinReadiness } from './checkin-readiness.js';
import { loadCloudIdentity } from './cloud-checkin-identity.js';
import { obj, parseJson, reqKey, requireAuthorizedStaff, str, type CloudCheckinReceipt } from './cloud-checkin-policy.js';

export const REHEARSAL_PREFIX = 'LONGAO:TEST:1:';
export const rehearsalScope = Object.freeze({
  appid: 'wx4eea59a2b7f7596b', environment: 'longao-test-d7g54t8aa2fc07d2b',
});
const action = 'checkin.rehearsal.issue';
interface Rehearsal {
  testOnly: true;
  ticketId: string;
  tripId: string;
  stationId: string;
  driverAccountId: string;
  fromName: string;
  toName: string;
  departureAt: string;
  expiresMs: number;
  tokenHash: string;
  tokenCipher: string;
  state: 'TEST_ISSUED' | 'TEST_CHECKED_IN';
  amountFen: 0;
  paymentStatus: 'NOT_APPLICABLE';
  receipt?: CloudCheckinReceipt;
  requestKey?: string;
  payloadHash?: string;
}
type Operation = { operation_id: string; payload_hash: string; result: unknown };

export function rehearsalEnabled() {
  return process.env.CLOUD_CHECKIN_REHEARSAL_ENABLED === 'true'
    && process.env.CBR_ENV_ID === rehearsalScope.environment
    && process.env.WECHAT_APP_ID === rehearsalScope.appid
    && process.env.DATABASE_DRIVER === 'mysql';
}
function windowEnd(departureAt: string) {
  const end = Date.parse(departureAt);
  const day = new Date(end + 28800000).toISOString().slice(0, 10);
  if (Date.now() < Date.parse(day + 'T00:00:00+08:00') || Date.now() >= end) {
    throw new ConflictException('测试票也须选择北京时间当天尚未发车的班次');
  }
  return end;
}

@Injectable()
export class CheckinRehearsalService {
  constructor(@Inject(CloudTicketStore) private readonly store: CloudTicketStore) {}

  private ensure() {
    if (!rehearsalEnabled() || !this.store.checkinEnabled()) {
      throw new ForbiddenException('测试核销仅在指定测试云显式开启');
    }
  }

  private async row(tx: SqlExecutor, appid: string, id: string, tripId: string) {
    const row = (await tx.query<Operation>(
      `SELECT operation_id,payload_hash,result FROM admin_operation_results
       WHERE environment=$1 AND appid=$2 AND operation_id=$3 AND action=$4 AND target_id=$5`,
      [rehearsalScope.environment, appid, id, action, tripId],
    )).rows[0];
    if (!row) throw new NotFoundException('测试票不存在');
    return parseJson<Rehearsal>(row.result);
  }

  private publicTicket(appid: string, id: string, value: Rehearsal) {
    const token = this.store.open<{ token: string }>('checkin-rehearsal', appid, id, value.tokenCipher).token;
    const qr = value.state === 'TEST_ISSUED' && Date.now() < value.expiresMs
      ? QRCode.create(REHEARSAL_PREFIX + id + ':' + token, { errorCorrectionLevel: 'M' }).modules : null;
    return {
      id, ticketId: value.ticketId, testOnly: true, state: value.state,
      amountFen: 0, paymentStatus: 'NOT_APPLICABLE', tripId: value.tripId,
      fromName: value.fromName, toName: value.toName, departureAt: value.departureAt,
      expiresAt: new Date(value.expiresMs).toISOString(), receipt: value.receipt ?? null,
      notice: '测试核销单：不扣费、不占座、不用于实际乘车。',
      qr: qr ? { size: qr.size, data: Array.from(qr.data) } : null,
    };
  }

  async issue(req: AdminRequest, input: unknown) {
    this.ensure();
    const body = object(input, ['tripId', 'stationId', 'reason']);
    const tripId = uuid(body.tripId), stationId = uuid(body.stationId);
    const reason = text(body.reason, 1, 200), key = reqKey(header(req, 'idempotency-key'));
    if (key.length > 64) throw new ConflictException('请求标识过长');
    const payloadHash = digest({ tripId, stationId, reason });
    return this.store.catalog.snapshot(async (tx, appid, items) => {
      const p = (await session(tx, req, true, true, true)).principal;
      requireBusiness(p, ['admin.checkin.configure'], tripId);
      const scope = [config().environment, appid, p.staff!.canonicalActorId, action, tripId, key];
      const previous = (await tx.query<Operation>(
        `SELECT operation_id,payload_hash,result FROM admin_operation_results
         WHERE environment=$1 AND appid=$2 AND canonical_actor_id=$3 AND action=$4 AND target_id=$5 AND request_key=$6`,
        scope,
      )).rows[0];
      if (previous) {
        if (previous.payload_hash !== payloadHash) throw new ConflictException('请求标识已用于其他测试单');
        return this.publicTicket(appid, previous.operation_id, parseJson<Rehearsal>(previous.result));
      }
      const board = await checkinReadiness(tx, appid, items, tripId, true);
      const driver = await loadCloudIdentity(tx, appid, board.view.assignedDriver);
      if (!driver?.roles.includes('ADMIN') || driver.fleetKind !== 'SELF_OPERATED'
        || board.view.issue || !board.view.assignedStations.includes(stationId)) {
        throw new ConflictException('请先给兼任司机的管理员分配本班次及上车站');
      }
      const stop = board.current.stops.find(s => s.stationId === stationId);
      if (!stop || !board.view.stops.some(s => s.id === stationId)) {
        throw new ConflictException('请选择可上车的核销站点');
      }
      const expiresMs = Math.min(Date.now() + 30 * 60000, windowEnd(stop.departureAt));
      const id = randomUUID(), token = randomBytes(32).toString('hex');
      const value: Rehearsal = {
        testOnly: true, ticketId: 'TEST-' + id, tripId, stationId, driverAccountId: driver.id,
        fromName: stop.name, toName: board.current.stops.at(-1)!.name, departureAt: stop.departureAt,
        expiresMs, tokenHash: digest(token), tokenCipher: this.store.seal('checkin-rehearsal', appid, id, { token }),
        state: 'TEST_ISSUED', amountFen: 0, paymentStatus: 'NOT_APPLICABLE',
      };
      await tx.query(
        `INSERT INTO admin_operation_results(environment,appid,canonical_actor_id,action,target_id,request_key,
          operation_id,payload_hash,state,response_code,result,created_at_ms,updated_at_ms)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'SUCCEEDED',201,$9,$10,$10)`,
        [...scope, id, payloadHash, JSON.stringify(value), Date.now()],
      );
      await audit(tx, p, action, tripId, reason);
      return this.publicTicket(appid, id, value);
    });
  }

  async inspectOrConfirm(p: Principal, tripId: string, input: unknown, confirm: boolean) {
    this.ensure();
    const data = obj(input), stationId = str(data.stationId, '上车站', 36);
    const code = str(data.code, '测试票码', 180);
    const match = /^LONGAO:TEST:1:([a-f0-9-]{36}):([a-f0-9]{64})$/.exec(code);
    if (!match) throw new NotFoundException('测试票码无效');
    const id = uuid(match[1]), tokenHash = digest(match[2]);
    const key = confirm ? reqKey(data.requestKey) : '';
    const payloadHash = digest({ tripId, stationId, tokenHash, grant: data.grantVersion, plan: data.planVersion });
    const run = async (tx: SqlExecutor, appid: string, items: Parameters<typeof checkinReadiness>[2]) => {
      const { g, plan, u, trip } = await requireAuthorizedStaff(tx, appid, items, p, tripId, stationId, confirm);
      const value = await this.row(tx, appid, id, tripId);
      if (p.role !== 'DRIVER' || !u.roles.includes('ADMIN') || value.driverAccountId !== u.id || value.stationId !== stationId
        || value.tokenHash !== tokenHash) throw new ForbiddenException('测试票不属于当前司机或上车站');
      if (confirm) {
        await this.assertUnusedKey(tx, appid, u.id, key, id);
        const real = await tx.query('SELECT ticket_id FROM cloud_checkins WHERE appid=$1 AND actor_id=$2 AND request_key=$3',
          [appid, u.id, key]);
        if (real.rows.length) throw new ConflictException('请求标识已用于正式核销');
      }
      if (value.receipt) {
        if (confirm && value.requestKey === key && value.payloadHash === payloadHash) {
          return { ...value.receipt, testOnly: true, replayed: true };
        }
        throw new ConflictException('该测试票已核销，请查询原记录');
      }
      if (Date.now() >= value.expiresMs) throw new ConflictException('测试票已过期，请重新签发');
      if (trip.suspension || trip.stopTimes?.find(s => s.stationId === stationId)?.departureAt !== value.departureAt) {
        throw new ConflictException('班次已变更或停运，请重新核对');
      }
      windowEnd(value.departureAt);
      if (!confirm) return {
        ticketId: value.ticketId, nameMasked: '【测试不扣费】虚构乘客', ticketType: 'ADULT',
        fromName: value.fromName, toName: value.toName, departureAt: value.departureAt,
        grantVersion: g.version, planVersion: plan.version, testOnly: true,
      };
      if (data.grantVersion !== g.version || data.planVersion !== plan.version) {
        throw new ConflictException('授权或班次安排已更新，请重新验票');
      }
      value.receipt = {
        ticketId: value.ticketId, tripId, stationId, actorId: u.id, role: p.role,
        checkedAt: new Date(Date.now()).toISOString(), grantVersion: g.version, planVersion: plan.version, mode: 'CLOUD_MYSQL',
      };
      value.state = 'TEST_CHECKED_IN';
      value.requestKey = key;
      value.payloadHash = payloadHash;
      await tx.query(
        `UPDATE admin_operation_results SET result=$4,updated_at_ms=$5
         WHERE environment=$1 AND appid=$2 AND operation_id=$3 AND action=$6`,
        [rehearsalScope.environment, appid, id, JSON.stringify(value), Date.now(), action],
      );
      return { ...value.receipt, testOnly: true, replayed: false };
    };
    return confirm ? this.store.catalog.snapshot(run) : this.store.catalog.readSnapshot(run);
  }

  async assertUnusedKey(tx: SqlExecutor, appid: string, actorId: string, key: string, exceptId = '') {
    if (!rehearsalEnabled()) return;
    const rows = await tx.query(
      `SELECT operation_id FROM admin_operation_results WHERE environment=$1 AND appid=$2 AND action=$3
       AND JSON_UNQUOTE(JSON_EXTRACT(result,'$.driverAccountId'))=$4
       AND JSON_UNQUOTE(JSON_EXTRACT(result,'$.requestKey'))=$5 AND operation_id<>$6 LIMIT 1`,
      [rehearsalScope.environment, appid, action, actorId, key, exceptId],
    );
    if (rows.rows.length) throw new ConflictException('请求标识已用于其他测试核销');
  }

  async receipts(tx: SqlExecutor, appid: string, p: Principal, tripId: string, stationIds: string[], key?: string) {
    if (!rehearsalEnabled() || p.role !== 'DRIVER') return [];
    const rows = (await tx.query<{ result: unknown }>(
      `SELECT result FROM admin_operation_results WHERE environment=$1 AND appid=$2 AND action=$3 AND target_id=$4
       AND JSON_UNQUOTE(JSON_EXTRACT(result,'$.driverAccountId'))=$5
       AND JSON_UNQUOTE(JSON_EXTRACT(result,'$.state'))='TEST_CHECKED_IN'
       ${key ? "AND JSON_UNQUOTE(JSON_EXTRACT(result,'$.requestKey'))=$6" : ''}
       ORDER BY updated_at_ms DESC LIMIT 100`,
      [rehearsalScope.environment, appid, action, tripId, p.identity.id, ...(key ? [key] : [])],
    )).rows;
    return rows.map(row => parseJson<Rehearsal>(row.result))
      .filter(row => row.receipt && stationIds.includes(row.stationId) && (!key || row.requestKey === key))
      .map(row => ({ ...row.receipt!, testOnly: true }));
  }
}
