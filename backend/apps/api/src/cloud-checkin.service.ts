import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { manualPreview, recordMismatch, rejectionByKey } from './cloud-manual-checkin.js';
import type { Principal } from './access.js';
import { CloudTicketStore, digest } from './cloud-ticket-store.js';
import { CheckinRehearsalService, REHEARSAL_PREFIX } from './checkin-rehearsal.service.js';
import { cloudCheckinBoard } from './cloud-checkin-board.js';
import { saveCheckinGrant, saveCheckinPlan } from './cloud-checkin-arrange.js';
import {
  type CloudCheckinReceipt, obj, parseCloudTicketCode, parseJson, readCloudPlan,
  reqKey, requireAuthorizedStaff, requireCheckinManager, requireCloudActor,
  str, validateCloudTicketInContext,
} from './cloud-checkin-policy.js';
@Injectable()
export class CloudCheckinService {
  constructor(
    @Inject(CloudTicketStore) private readonly store: CloudTicketStore,
    @Inject(CheckinRehearsalService) private readonly rehearsal: CheckinRehearsalService,
  ) {}
  private ensureReady() {
    if (!this.store.checkinEnabled())
      throw new ServiceUnavailableException('云端班次核销尚未开放');
  }
  async board(p: Principal) {
    this.ensureReady();
    return cloudCheckinBoard(this.store, p);
  }
  async plan(p: Principal, tripId: string, value: unknown) {
    this.ensureReady();
    return this.store.catalog.snapshot(async (tx, appid, items) => {
      const actor = await requireCheckinManager(tx, appid, p, true);
      return saveCheckinPlan(tx, appid, items, actor.id, tripId, value);
    });
  }
  async grant(p: Principal, tripId: string, value: unknown) {
    this.ensureReady();
    return this.store.catalog.snapshot(async (tx, appid, items) => {
      const actor = await requireCheckinManager(tx, appid, p, true);
      return saveCheckinGrant(tx, appid, items, actor.id, tripId, value);
    });
  }
  async inspect(p: Principal, tripId: string, value: unknown) {
    this.ensureReady();
    const data = obj(value);
    if (typeof data.code === 'string' && data.code.startsWith(REHEARSAL_PREFIX)) {
      return this.rehearsal.inspectOrConfirm(p, tripId, data, false);
    }
    const stationId = str(data.stationId, '上车站', 36);
    const token = parseCloudTicketCode(data.code);
    return this.store.catalog.readSnapshot(async (tx, appid, items) => {
      const { g, plan } = await requireAuthorizedStaff(tx, appid, items, p, tripId, stationId);
      const { ticket, order } = await validateCloudTicketInContext(this.store, tx, appid, items, tripId, stationId, token);
      return {
        ...manualPreview(ticket, order, p.role),
        ticketId: ticket.id, nameMasked: Array.from(ticket.name)[0] + '**',
        ticketType: ticket.ticketType, fromName: order.selection.from.name,
        toName: order.selection.to.name, departureAt: order.selection.departureAt,
        grantVersion: g.version, planVersion: plan.version,
      };
    });
  }
  async checkIn(p: Principal, tripId: string, value: unknown) {
    this.ensureReady();
    const data = obj(value);
    if (typeof data.code === 'string' && data.code.startsWith(REHEARSAL_PREFIX)) {
      return this.rehearsal.inspectOrConfirm(p, tripId, data, true);
    }
    const stationId = str(data.stationId, '上车站', 36);
    const requestKey = reqKey(data.requestKey);
    const token = parseCloudTicketCode(data.code);
    const payloadHash = digest({
      tripId, stationId, tokenHash: digest(token),
      ...(data.manualDecision === undefined ? {} : { manualDecision: data.manualDecision }),
      grantVersion: data.grantVersion, planVersion: data.planVersion,
    });
    return this.store.catalog.snapshot(async (tx, appid, items) => {
      const { g, plan, u } = await requireAuthorizedStaff(tx, appid, items, p, tripId, stationId, true);
      await this.rehearsal.assertUnusedKey(tx, appid, u.id, requestKey);
      const prior = (await tx.query<{
        role: string;
        payload_hash: string;
        body: unknown;
      }>('SELECT role,payload_hash,body FROM cloud_checkins WHERE appid=$1 AND actor_id=$2 AND request_key=$3', [appid, u.id, requestKey])).rows[0];
      if (prior) {
        if (prior.payload_hash !== payloadHash || prior.role !== p.role) {
          throw new ConflictException('请求标识已用于不同核销内容');
        }
        return {
          ...parseJson<CloudCheckinReceipt>(prior.body), replayed: true
        };
      }
      const rejected = await rejectionByKey(tx, appid, u.id, tripId, requestKey);
      if (rejected) {
        if (rejected.payloadHash !== payloadHash || rejected.receipt.role !== p.role) {
          throw new ConflictException('请求标识已用于其他查验');
        }
        return { ...rejected.receipt, replayed: true };
      }
      if (data.grantVersion !== g.version || data.planVersion !== plan.version) {
        throw new ConflictException('授权或班次安排已更新，请重新验票');
      }
      const { ticket, ctx } = await validateCloudTicketInContext(this.store, tx, appid, items, tripId, stationId, token);
      const checkedAt = new Date(Date.now()).toISOString();
      const receipt: CloudCheckinReceipt = {
        ticketId: ticket.id, tripId, stationId, actorId: u.id, role: p.role,
        checkedAt, grantVersion: g.version, planVersion: plan.version, mode: 'CLOUD_MYSQL',
      };
      if (ticket.manualIdentityRequired) {
        manualPreview(ticket, ctx.order, p.role);
        if (data.manualDecision !== 'MATCH' && data.manualDecision !== 'MISMATCH') {
          throw new ConflictException('请用新版司机端核对票、人、证后确认');
        }
        receipt.manualDecision = data.manualDecision;
        if (data.manualDecision === 'MISMATCH') {
          await recordMismatch(tx, appid, { requestKey, payloadHash, receipt });
          return { ...receipt, replayed: false };
        }
      } else if (data.manualDecision !== undefined) {
        throw new ConflictException('本票无需待查确认，请重新验票');
      }
      ticket.state = 'CHECKED_IN';
      ticket.checkedAt = checkedAt;
      await this.store.saveTicket(ctx, ticket);
      await tx.query(
        `INSERT INTO cloud_checkins(
          appid,ticket_id,trip_id,order_id,station_id,actor_id,role,request_key,payload_hash,checked_ms,body
        ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [appid, ticket.id, tripId, ctx.order.id, stationId, u.id, p.role,
          requestKey, payloadHash, Date.parse(checkedAt), JSON.stringify(receipt)],
      );
      await this.store.event(ctx, u.id, 'CLOUD_TICKET_CHECKED_IN');
      return {
        ...receipt, replayed: false
      };
    });
  }
  async result(p: Principal, tripId: string, requestKey: string) {
    this.ensureReady();
    reqKey(requestKey);
    return this.store.catalog.readSnapshot(async (tx, appid, items) => {
      const { g, u } = await requireAuthorizedStaff(tx, appid, items, p, tripId);
      const row = (await tx.query<{
        body: unknown;
      }>('SELECT body FROM cloud_checkins WHERE appid=$1 AND actor_id=$2 AND role=$3 AND trip_id=$4 AND request_key=$5', [appid, u.id, p.role, tripId, requestKey])).rows[0];
      if (!row) {
        const rejected = await rejectionByKey(tx, appid, u.id, tripId, requestKey);
        if (rejected && rejected.receipt.role === p.role && g.stationIds.includes(rejected.receipt.stationId)) {
          return { receipt: rejected.receipt };
        }
        return {
          receipt: (await this.rehearsal.receipts(tx, appid, p, tripId, g.stationIds, requestKey))[0] ?? null
        };
      }
      const receipt = parseJson<CloudCheckinReceipt>(row.body);
      if (!g.stationIds.includes(receipt.stationId))
        throw new ForbiddenException('该站授权已撤销');
      return {
        receipt
      };
    });
  }
  async history(p: Principal, tripId: string) {
    this.ensureReady();
    return this.store.catalog.readSnapshot(async (tx, appid, items) => {
      const u = await requireCloudActor(tx, appid, p);
      const manage = p.role === 'ADMIN' && u.permissions.includes('admin.checkin.manage');
      const g = manage ? null : (await requireAuthorizedStaff(tx, appid, items, p, tripId)).g;
      if (manage && !await readCloudPlan(tx, appid, tripId))
        throw new NotFoundException('核销安排不存在');
      const checkinRows = (await tx.query<{
        body: unknown;
      }>('SELECT body FROM cloud_checkins WHERE appid=$1 AND trip_id=$2 ORDER BY checked_ms DESC,ticket_id ASC', [appid, tripId])).rows;
      const receipts = checkinRows
        .map(r => parseJson<CloudCheckinReceipt>(r.body))
        .filter(r => manage || (r.actorId === u.id && r.role === p.role && g!.stationIds.includes(r.stationId)));
      if (g) receipts.push(...await this.rehearsal.receipts(tx, appid, p, tripId, g.stationIds));
      const eventRows = manage ? (await tx.query<{
        actor_id: string;
        kind: string;
        before_json: unknown;
        after_json: unknown;
        created_at: unknown;
      }>('SELECT actor_id,kind,before_json,after_json,created_at FROM cloud_checkin_events WHERE appid=$1 AND trip_id=$2 ORDER BY seq DESC', [appid, tripId])).rows : [];
      const events = eventRows.map(e => ({
        actor_id: e.actor_id, kind: e.kind,
        before_json: e.before_json === null || typeof e.before_json === 'string' ? e.before_json : JSON.stringify(e.before_json),
        after_json: typeof e.after_json === 'string' ? e.after_json : JSON.stringify(e.after_json),
        created_at: e.created_at instanceof Date ? e.created_at.toISOString() : String(e.created_at),
      }));
      return {
        receipts, events
      };
    });
  }
}
