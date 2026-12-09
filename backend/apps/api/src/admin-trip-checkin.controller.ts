import { Body, ConflictException, Controller, Get, Header, Param, Post, Req, UseFilters } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AdminBusinessErrors } from './admin-business-errors.js';
import { allowed, requireBusiness } from './admin-business-policy.js';
import { config, fail, header, object, text, uuid, type AdminRequest } from './admin-http.js';
import { audit, session } from './admin-session.js';
import { manualTicketCounts } from './manual-ticket-read-port.js';
import { checkinReadiness } from './checkin-readiness.js';
import { saveCheckinGrant, saveCheckinPlan } from './cloud-checkin-arrange.js';
import { checkinCatalogToken } from './cloud-checkin-policy.js';
import { CloudTicketStore, digest } from './cloud-ticket-store.js';
import type { SqlExecutor } from './database.service.js';

async function authorize(tx: SqlExecutor, req: AdminRequest, id: string, write = false, lock = false) {
  const p = (await session(tx, req, write, write, lock)).principal;
  requireBusiness(p, ['admin.catalog'], id);
  const owner = p.staff!.source === 'WEB_STAFF' && allowed(p, ['admin.checkin.configure']);
  if (write && !owner) fail(403, 'PERMISSION_DENIED');
  return { p, owner };
}

@Controller('admin/trip-checkin')
@UseFilters(AdminBusinessErrors)
export class AdminTripCheckinController {
  constructor(private readonly store: CloudTicketStore) {}

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async view(@Req() req: AdminRequest, @Param('id') id: string) {
    await authorize(this.store.db, req, id);
    if (!this.store.checkinEnabled()) return { enabled: false, issue: '云端扫码核销尚未开启' };
    return this.store.catalog.readSnapshot(async (tx, appid, items) => {
      const { owner } = await authorize(tx, req, id);
      const result = await checkinReadiness(tx, appid, items, id, owner);
      const counts = await manualTicketCounts(tx, appid, [
        { id, stops: result.current.stops },
      ], this.store);
      const after = await authorize(tx, req, id);
      if (after.owner !== owner) fail(403, 'PERMISSION_DENIED');
      return { ...result.view, manualCount: counts.get(id) ?? 0 };
    });
  }

  @Post(':id')
  @Header('Cache-Control', 'no-store')
  async configure(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: unknown) {
    await authorize(this.store.db, req, id, true);
    if (!this.store.checkinEnabled()) throw new ConflictException('云端扫码核销尚未开启');
    const input = object(body, ['token', 'driverAccountId', 'stationIds', 'reason']);
    const selected = uuid(input.driverAccountId);
    const reason = text(input.reason, 1, 200);
    if (!Array.isArray(input.stationIds) || !input.stationIds.length) fail(400, 'INVALID_REQUEST');
    const stationIds = [...new Set(input.stationIds.map(uuid))].sort();
    const key = header(req, 'idempotency-key');
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) fail(400, 'INVALID_REQUEST');
    const payloadHash = digest([input.token, selected, stationIds, reason]);
    return this.store.catalog.snapshot(async (tx, appid, items) => {
      const { p } = await authorize(tx, req, id, true, true);
      const actor = p.staff!.staffId;
      const args = [config().environment, appid, actor, 'catalog.checkin.configure', id, key];
      const previous = (await tx.query<{ payload_hash: string }>(
        `SELECT payload_hash FROM admin_operation_results WHERE environment=$1 AND appid=$2
          AND canonical_actor_id=$3 AND action=$4 AND target_id=$5 AND request_key=$6 FOR UPDATE`, args,
      )).rows[0];
      if (previous) {
        if (previous.payload_hash !== payloadHash) fail(409, 'IDEMPOTENCY_MISMATCH');
        return { saved: true };
      }
      const state = await checkinReadiness(tx, appid, items, id, true);
      if (state.view.token !== input.token) throw new ConflictException('班次或授权已变化，请刷新后重新核对');
      const driver = state.view.drivers.find(item => item.accountId === selected);
      if (!driver) throw new ConflictException('缺少有效司机或已审核承运商');
      if (stationIds.some(stop => !state.view.stops.some(item => item.id === stop))) fail(400, 'INVALID_REQUEST');
      let plan = state.plan;
      if (state.view.issue || plan?.driverAccountId !== selected) {
        plan = await saveCheckinPlan(tx, appid, items, actor, id, {
          version: plan?.version || 0, tripVersion: state.current.trip.version, catalogToken: checkinCatalogToken(state.current),
          driverId: driver.driverId, merchantId: driver.merchantId, reason,
        });
      }
      const grant = state.grants.find(item => item.userId === selected && item.role === 'DRIVER');
      const next = await saveCheckinGrant(tx, appid, items, actor, id, {
        userId: selected, role: 'DRIVER', enabled: true, version: grant?.version || 0, planVersion: plan!.version,
        stationIds, reason,
      });
      await audit(tx, p, 'catalog.checkin.configure', id, reason, grant?.version || 0, next.version);
      await tx.query(
        `INSERT INTO admin_operation_results(environment,appid,canonical_actor_id,action,target_id,request_key,
          operation_id,payload_hash,state,response_code,result,created_at_ms,updated_at_ms)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'SUCCEEDED',201,$9,$10,$10)`,
        [...args, randomUUID(), payloadHash, JSON.stringify({ saved: true }), Date.now()],
      );
      return { saved: true };
    });
  }
}
