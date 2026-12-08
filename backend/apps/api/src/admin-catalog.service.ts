import type { TripDeletionReceipt } from './cloud-catalog-trip-delete.js';
import { dispatchEnabled, dispatchLabels, dispatchTrip } from './checkin-dispatch.js';
import { bookedTripIds } from './cloud-ticketing-read-port.js';
import { importCatalog } from './catalog-import.js';
import { deleteCommand } from './station-delete-policy.js';
import type { SqlExecutor } from './database.service.js';
import { validatedSettings, ticketSaleSettings } from './ticket-sale-settings.js';
import { ConflictException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from './database.service.js';
import { CloudCatalogService } from './cloud-catalog.service.js';
import { config, fail, header, object, sha, text } from './admin-http.js';
import type { AdminRequest } from './admin-http.js';
import { audit, session } from './admin-session.js';
import { requireBusiness, allowed } from './admin-business-policy.js';
import type { Route, Station, Trip } from './catalog.service.js';
import { scheduleObject } from './catalog-schedule.js';

@Injectable()
export class AdminCatalogService {
  constructor(private readonly db: DatabaseService, private readonly catalog: CloudCatalogService) {}

  async overview(req: AdminRequest) {
    const p = (await session(this.db, req)).principal;
    requireBusiness(p, ['admin.catalog']);
    const result = await this.catalog.overview();
    const extra = await this.catalog.read(async (tx, appid) => ({
      booked: await bookedTripIds(tx, appid),
      drivers: allowed(p, ['admin.checkin.configure']) ? await dispatchLabels(tx, appid) : new Map<string, string>(),
    }));
    await session(this.db, req);
    return { ...result, trips: result.trips.map(trip => ({
      ...trip, hasOrders: extra.booked.has(trip.id), driverLabel: extra.drivers.get(trip.id),
    })) };
  }

  async saveSaleSettings(req: AdminRequest, input: unknown) {
    const principal = (await session(this.db, req, true)).principal;
    requireBusiness(principal, ['admin.catalog']);
    const requested = validatedSettings(input);
    return this.catalog.snapshot(async (tx, appid) => {
      const actor = (await session(tx, req, true, true, true)).principal;
      requireBusiness(actor, ['admin.catalog']);
      const before = ticketSaleSettings();
      if (requested.version !== before.version) {
        throw new ConflictException('规则已更新，请重新载入后修改');
      }
      const after = { ...requested, version: before.version + 1 };
      const params = [appid, 'sale-settings', 'platform', JSON.stringify(after)];
      await tx.query(
        `INSERT INTO cloud_catalog_items(appid,kind,id,body) VALUES($1,$2,$3,$4)
         ON DUPLICATE KEY UPDATE body=$4`, params,
      );
      await tx.query(
        `INSERT INTO cloud_catalog_audit(appid,actor_id,kind,item_id,before_json,after_json)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [appid, actor.staff!.staffId, 'sale-settings', 'platform', JSON.stringify(before), JSON.stringify(after)],
      );
      return after;
    });
  }

  async impact(req: AdminRequest, id: string, version: unknown) {
    requireBusiness((await session(this.db, req)).principal, ['admin.catalog']);
    return this.catalog.impact(id, version);
  }

  async importFile(req: AdminRequest, kind: string, input: unknown) {
    if (kind !== 'routes' && kind !== 'trips') fail(400, 'INVALID_REQUEST');
    const data = object(input, ['records'], ['confirm']);
    requireBusiness((await session(this.db, req, true, true)).principal, ['admin.catalog']);
    return this.catalog.snapshot(async (tx, appid, rows) => {
      const p = (await session(tx, req, true, true, true)).principal;
      requireBusiness(p, ['admin.catalog']);
      return importCatalog(tx, appid, rows, p.staff!.staffId, kind as 'routes' | 'trips', data.records, data.confirm);
    });
  }

  async schedulePreview(req: AdminRequest, input: unknown) {
    requireBusiness((await session(this.db, req, true)).principal, ['admin.catalog']);
    const result = await this.catalog.schedulePreview(input);
    await session(this.db, req);
    return result;
  }

  async schedulePublish(req: AdminRequest, input: unknown) {
    const data = scheduleObject(input);
    const key = header(req, 'idempotency-key');
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(key) || data.requestKey !== key) fail(400, 'INVALID_REQUEST');
    const p = (await session(this.db, req, true, true)).principal;
    requireBusiness(p, ['admin.catalog']);
    const reason = text(data.reason, 1, 200);
    return this.catalog.schedulePublish(input, p.staff!.staffId, {
      before: async tx => {
        requireBusiness((await session(tx, req, true, true, true)).principal, ['admin.catalog']);
      },
      after: async (tx, result) => {
        await audit(tx, p, 'catalog.schedule.publish', result.batchId, reason, 0, 1);
      },
    });
  }

  async scheduleResult(req: AdminRequest, key: string) {
    const p = (await session(this.db, req)).principal;
    requireBusiness(p, ['admin.catalog']);
    return this.catalog.scheduleResult(p.staff!.staffId, key);
  }

  async save(req: AdminRequest, kind: string, id: string | undefined, input: unknown) {
    const data = object(input, ['item', 'reason'], ['dispatch']);
    const reason = text(data.reason, 1, 200);
    const { actor, hooks } = await this.operation(req, 'catalog.' + kind, id, data, reason, 201);
    if (data.dispatch === undefined) return this.catalog.save(kind, id, data.item, actor, hooks);
    if (kind !== 'trips' || !id || !dispatchEnabled()) fail(409, 'BUSINESS_REJECTED');
    const change = object(data.dispatch, ['token', 'driver']);
    const command = { token: text(change.token, 1, 128), driver: text(change.driver, 0, 64) };
    return this.catalog.save(kind, id, data.item, actor, {
      ...hooks,
      before: async tx => {
        const p = (await session(tx, req, true, true, true)).principal;
        if (p.staff?.source !== 'WEB_STAFF') fail(403, 'PERMISSION_DENIED');
        requireBusiness(p, ['admin.checkin.configure']);
        return hooks.before(tx);
      },
      dispatch: (tx, appid, rows, item) => dispatchTrip(tx, appid, rows, item, actor, command, reason),
    });
  }

  async deleteStation(req: AdminRequest, id: string, input: unknown) {
    const data = deleteCommand(input);
    const { actor, hooks } = await this.operation(req, 'catalog.stations.delete', id, data, data.reason, 200);
    return this.catalog.deleteStation(id, data.version, actor, hooks);
  }

  async deleteRoute(req: AdminRequest, id: string, input: unknown) {
    const data = deleteCommand(input);
    const { actor, hooks } = await this.operation(req, 'catalog.routes.delete', id, data, data.reason, 200);
    return this.catalog.deleteRoute(id, data.version, actor, hooks);
  }

  async deleteTrip(req: AdminRequest, id: string, input: unknown) {
    const data = deleteCommand(input);
    const { actor, hooks } = await this.operation<TripDeletionReceipt>(req, 'catalog.trips.delete', id, data, data.reason, 200);
    return this.catalog.deleteTrip(id, data.version, actor, hooks);
  }

  private async operation<T extends { id: string; version: number } = Station | Route | Trip>(req: AdminRequest, action: string, id: string | undefined,
    data: object, reason: string, status: number) {
    const key = header(req, 'idempotency-key');
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) fail(400, 'INVALID_REQUEST');
    const p = (await session(this.db, req, true, true)).principal;
    requireBusiness(p, ['admin.catalog']);
    const c = config();
    const target = id || 'new';
    const values = [c.environment, c.appid, p.staff!.staffId, action, target, key];
    const digest = sha(JSON.stringify(data));
    return { actor: p.staff!.staffId, hooks: {
      before: async (tx: SqlExecutor) => {
        const current = (await session(tx, req, true, true, true)).principal;
        requireBusiness(current, ['admin.catalog']);
        const prior = (await tx.query<{ payload_hash: string; result: T }>(
          `SELECT payload_hash,result FROM admin_operation_results WHERE environment=$1 AND appid=$2
           AND canonical_actor_id=$3 AND action=$4 AND target_id=$5 AND request_key=$6 FOR UPDATE`, values,
        )).rows[0];
        if (prior && prior.payload_hash !== digest) fail(409, 'IDEMPOTENCY_MISMATCH');
        return prior?.result;
      },
      after: async (tx: SqlExecutor, item: T) => {
        await audit(tx, p, action, item.id, reason, item.version - 1, item.version);
        await tx.query(
          `INSERT INTO admin_operation_results(environment,appid,canonical_actor_id,action,target_id,request_key,
           operation_id,payload_hash,state,response_code,result,created_at_ms,updated_at_ms)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,'SUCCEEDED',$11,$9,$10,$10)`,
          [...values, randomUUID(), digest, JSON.stringify(item), Date.now(), status],
        );
      },
    } };
  }

  async result(req: AdminRequest, key: string, kind: string, target: string, operation = 'save') {
    if (!['routes', 'stations', 'trips'].includes(kind) ||
      !['save', 'delete'].includes(operation)) fail(400, 'INVALID_REQUEST');
    const p = (await session(this.db, req)).principal;
    requireBusiness(p, ['admin.catalog']);
    const c = config();
    const row = (await this.db.query<{ result: unknown }>(
      `SELECT result FROM admin_operation_results WHERE environment=$1 AND appid=$2 AND canonical_actor_id=$3
       AND action=$4 AND target_id=$5 AND request_key=$6`,
      [c.environment, c.appid, p.staff!.staffId, 'catalog.' + kind + (operation === 'delete' ? '.delete' : ''), target, key],
    )).rows[0];
    if (!row) fail(404, 'RESOURCE_NOT_FOUND');
    return row;
  }
}
