import { Body, Controller, Get, Header, Param, Post, Query, Req, UseFilters, ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from './database.service.js';
import { CloudCatalogService } from './cloud-catalog.service.js';
import type { Trip } from './catalog.service.js';
import { config, fail, header, object, sha, text, uuid, type AdminRequest } from './admin-http.js';
import { audit, session } from './admin-session.js';
import { requireBusiness } from './admin-business-policy.js';
import { AdminBusinessErrors } from './admin-business-errors.js';
import { assertFleetTrip, fleetInput, type FleetVehicle } from './fleet-policy.js';

const decode = <T>(value: T | string): T => typeof value === 'string' ? JSON.parse(value) as T : value;

@Controller('admin/fleet')
@UseFilters(AdminBusinessErrors)
export class AdminFleetController {
  constructor(private readonly db: DatabaseService, private readonly catalog: CloudCatalogService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Req() req: AdminRequest) {
    requireBusiness((await session(this.db, req)).principal, ['admin.catalog']);
    const items = (await this.db.query<{ body: FleetVehicle | string }>(
      "SELECT body FROM cloud_catalog_items WHERE appid=$1 AND kind='vehicles' ORDER BY id", [config().appid],
    )).rows.map(row => decode(row.body)).filter(v => !v.deletedAt);
    await session(this.db, req);
    return { items };
  }

  @Get(':id/history')
  @Header('Cache-Control', 'no-store')
  async history(@Req() req: AdminRequest, @Param('id') id: string, @Query('before') before?: string) {
    requireBusiness((await session(this.db, req)).principal, ['admin.catalog']);
    uuid(id);
    if (before && !/^[1-9][0-9]{0,17}$/.test(before)) fail(400, 'INVALID_REQUEST');
    const rows = (await this.db.query<{ seq: string; after_json: FleetVehicle | string; created_at: string }>(
      `SELECT seq,after_json,created_at FROM cloud_catalog_audit WHERE appid=$1 AND kind='vehicles' AND item_id=$2
       ${before ? 'AND seq<$3' : ''} ORDER BY seq DESC LIMIT 31`, [config().appid, id, ...(before ? [before] : [])],
    )).rows;
    await session(this.db, req);
    return { items: rows.slice(0, 30).map(row => ({ sequence: String(row.seq), at: row.created_at, vehicle: decode(row.after_json) })),
      next: rows.length > 30 ? String(rows[29]!.seq) : null };
  }

  @Get('results/:key')
  @Header('Cache-Control', 'no-store')
  async result(@Req() req: AdminRequest, @Param('key') key: string) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) fail(400, 'INVALID_REQUEST');
    const p = (await session(this.db, req)).principal;
    requireBusiness(p, ['admin.catalog']);
    const row = (await this.db.query<{ result: FleetVehicle | string }>(
      `SELECT result FROM admin_operation_results WHERE environment=$1 AND appid=$2
       AND canonical_actor_id=$3 AND action='fleet.save' AND request_key=$4`,
      [config().environment, config().appid, p.staff!.staffId, key],
    )).rows[0];
    if (!row) fail(404, 'RESOURCE_NOT_FOUND');
    await session(this.db, req);
    return decode(row.result);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  async save(@Req() req: AdminRequest, @Body() input: unknown) {
    const data = object(input, ['item', 'reason'], ['id', 'remove']);
    if (data.remove !== undefined && (data.remove !== true || !data.id)) fail(400, 'INVALID_REQUEST');
    const id = data.id ? uuid(data.id) : undefined;
    const item = fleetInput(data.item);
    const reason = text(data.reason, 1, 200);
    const key = header(req, 'idempotency-key');
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) fail(400, 'INVALID_REQUEST');
    requireBusiness((await session(this.db, req, true)).principal, ['admin.catalog']);
    return this.catalog.snapshot(async (tx, appid, rows) => {
      const principal = (await session(tx, req, true, true, true)).principal;
      requireBusiness(principal, ['admin.catalog']);
      const values = [config().environment, appid, principal.staff!.staffId, 'fleet.save', id || 'new', key];
      const digest = sha(JSON.stringify({ id, item, reason, remove: data.remove }));
      const prior = (await tx.query<{ payload_hash: string; result: FleetVehicle | string }>(
        `SELECT payload_hash,result FROM admin_operation_results WHERE environment=$1 AND appid=$2
         AND canonical_actor_id=$3 AND action=$4 AND target_id=$5 AND request_key=$6 FOR UPDATE`, values,
      )).rows[0];
      if (prior) {
        if (prior.payload_hash !== digest) fail(409, 'IDEMPOTENCY_MISMATCH');
        return decode(prior.result);
      }
      const vehicles = (await tx.query<{ body: FleetVehicle | string }>(
        "SELECT body FROM cloud_catalog_items WHERE appid=$1 AND kind='vehicles'", [appid],
      )).rows.map(row => decode(row.body)).filter(v => !v.deletedAt);
      const before = vehicles.find(vehicle => vehicle.id === id);
      if (id && !before) fail(404, 'RESOURCE_NOT_FOUND');
      if (item.version !== (before?.version || 0)) fail(409, 'VERSION_CONFLICT');
      if (vehicles.some(vehicle => vehicle.id !== id && vehicle.plate === item.plate)) throw new ConflictException('车牌已登记');
      const trips = rows.filter(row => row.kind === 'trips').map(row => row.body as Trip);
      if (before && before.plate !== item.plate && trips.some(trip => trip.vehiclePlate === before.plate)) {
        throw new ConflictException('车牌已有班次记录，请另建车辆保留原车牌历史');
      }
      const after: FleetVehicle = { ...item, id: id || randomUUID(), version: item.version + 1, updatedAt: new Date().toISOString() };
      if (data.remove && before) {
        Object.assign(after, before, {
          enabled: false, deletedAt: after.updatedAt, updatedAt: after.updatedAt, version: before.version + 1,
        });
      }
      for (const trip of trips) {
        if (!after.enabled && trip.vehiclePlate === after.plate && !trip.suspension && !trip.cancelledAt
          && !trip.archivedAt && !(Date.parse(trip.stopTimes?.at(-1)?.arrivalAt || trip.departureAt) < Date.now())) {
          throw new ConflictException('车辆关联未结束班次（' + trip.departureAt.slice(0, 16).replace('T', ' ')
            + '），请先在班次管理更换车辆或解除安排');
        }
        assertFleetTrip(after, trip);
      }
      await tx.query(
        `INSERT INTO cloud_catalog_items(appid,kind,id,body) VALUES($1,'vehicles',$2,$3)
         ON DUPLICATE KEY UPDATE body=$3`, [appid, after.id, JSON.stringify(after)],
      );
      await tx.query(
        `INSERT INTO cloud_catalog_audit(appid,actor_id,kind,item_id,before_json,after_json)
         VALUES($1,$2,'vehicles',$3,$4,$5)`,
        [appid, principal.staff!.staffId, after.id, before ? JSON.stringify(before) : null, JSON.stringify(after)],
      );
      await audit(tx, principal, data.remove ? 'fleet.delete' : 'fleet.save', after.id, reason, before?.version || 0, after.version);
      await tx.query(
        `INSERT INTO admin_operation_results(environment,appid,canonical_actor_id,action,target_id,request_key,
         operation_id,payload_hash,state,response_code,result,created_at_ms,updated_at_ms)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'SUCCEEDED',201,$9,$10,$10)`,
        [...values, randomUUID(), digest, JSON.stringify(after), Date.now()],
      );
      return after;
    });
  }
}
