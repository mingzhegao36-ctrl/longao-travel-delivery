import { assertDriverWindow } from './checkin-schedule-read-port.js';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Role } from './access.js';
import type { SqlExecutor } from './database.service.js';
import type { Route, Station, Trip } from './catalog.service.js';
import { loadCloudIdentities, qualifiedBinding, requirePlanIdentities } from './cloud-checkin-identity.js';
import {
  type CloudCheckinGrant, type CloudCheckinPlan, checkinCatalogToken, loadCloudIdentity,
  matchesPlan, obj, readCloudGrant, readCloudPlan, requireFreshCloudPlan, resolveTripStops, str,
} from './cloud-checkin-policy.js';

export type CheckinItems = { kind: string; body: Station | Route | Trip }[];

export async function saveCheckinPlan(tx: SqlExecutor, appid: string, items: CheckinItems,
  actorId: string, tripId: string, value: unknown) {
  const data = obj(value);
  const driverId = str(data.driverId, '当班司机标识', 64);
  const merchantId = str(data.merchantId, '承运商家标识', 64);
  const reason = str(data.reason, '核销安排说明', 200);
  const current = resolveTripStops(items, tripId);
  const { trip, route, stops } = current;
  if (data.catalogToken !== undefined && data.catalogToken !== checkinCatalogToken(current)) {
    throw new ConflictException('目录已变化，请刷新后重新确认安排');
  }
  const before = await readCloudPlan(tx, appid, tripId);
  if (data.version !== (before?.version || 0) || data.tripVersion !== trip.version) {
    throw new ConflictException('核销安排或班次版本已变化，请刷新后重试');
  }
  const binding = qualifiedBinding(await loadCloudIdentities(tx, appid), driverId, merchantId);
  await requirePlanIdentities(tx, appid, {
    driverId, merchantId, ...binding
  }, true);
  await assertDriverWindow(tx, appid, driverId, trip, items.filter(row => row.kind === 'trips').map(row => row.body as Trip));
  const next: CloudCheckinPlan = {
    tripId, version: (before?.version || 0) + 1, driverId, merchantId, ...binding,
    tripVersion: trip.checkinVersion ?? trip.version,
    routeVersion: route.checkinVersion ?? route.version,
    routeName: route.name,
    stops, reason, updatedAt: new Date().toISOString(), scopeNote: 'CHECKIN_ARRANGEMENT_ONLY',
  };
  await tx.query(
    `INSERT INTO cloud_checkin_plans(
      appid,trip_id,version,driver_id,merchant_id,trip_version,route_version,updated_ms,body
    ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
    ON DUPLICATE KEY UPDATE version=$3,driver_id=$4,merchant_id=$5,
      trip_version=$6,route_version=$7,updated_ms=$8,body=$9`,
    [appid, tripId, next.version, driverId, merchantId, next.tripVersion, next.routeVersion, Date.now(), JSON.stringify(next)],
  );
  await tx.query(
    `INSERT INTO cloud_checkin_events(appid,trip_id,actor_id,kind,before_json,after_json)
    VALUES($1,$2,$3,$4,$5,$6)`,
    [appid, tripId, actorId, 'PLAN', before ? JSON.stringify(before) : null, JSON.stringify(next)],
  );
  return next;
}

export async function saveCheckinGrant(tx: SqlExecutor, appid: string, items: CheckinItems,
  actorId: string, tripId: string, value: unknown) {
  const data = obj(value);
  const userId = str(data.userId, '工作人员', 36);
  const role = str(data.role, '角色', 16) as Role;
  const reason = str(data.reason, '授权或撤销原因', 200);
  if (!['DRIVER', 'ADMIN', 'MERCHANT'].includes(role) || typeof data.enabled !== 'boolean') {
    throw new BadRequestException('角色或授权状态无效');
  }
  const plan = data.enabled
    ? (await requireFreshCloudPlan(tx, appid, items, tripId, true)).plan
    : await readCloudPlan(tx, appid, tripId);
  if (!plan)
    throw new NotFoundException('核销安排不存在');
  const before = await readCloudGrant(tx, appid, tripId, userId, role);
  if (data.version !== (before?.version || 0) || data.planVersion !== plan.version) {
    throw new ConflictException('授权或安排已变化，请刷新后重试');
  }
  let stationIds = before?.stationIds || [];
  if (data.enabled) {
    const target = await loadCloudIdentity(tx, appid, userId, true);
    if (!target || !matchesPlan(target, role, plan)) {
      throw new ForbiddenException('只能授权当前任务司机或有效站点工作人员；商家人员须属于当前承运商且资质有效');
    }
    const validStops = plan.stops.slice(0, -1).map(s => s.stationId);
    if (!Array.isArray(data.stationIds) || !data.stationIds.length
      || data.stationIds.some(s => typeof s !== 'string' || !validStops.includes(s))) {
      throw new BadRequestException('请选择该班次有效上车站（不含终点站）');
    }
    stationIds = [...new Set(data.stationIds as string[])].sort();
  }
  else if (!before) {
    throw new NotFoundException('授权不存在');
  }
  const g: CloudCheckinGrant = {
    tripId, userId, role, version: (before?.version || 0) + 1,
    enabled: data.enabled === true, planVersion: plan.version,
    stationIds, reason, updatedAt: new Date().toISOString(),
  };
  await tx.query(
    `INSERT INTO cloud_checkin_grants(appid,trip_id,user_id,role,version,enabled,plan_version,updated_ms,body)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
    ON DUPLICATE KEY UPDATE version=$5,enabled=$6,plan_version=$7,updated_ms=$8,body=$9`,
    [appid, tripId, userId, role, g.version, g.enabled ? 1 : 0, g.planVersion, Date.now(), JSON.stringify(g)],
  );
  await tx.query(
    `INSERT INTO cloud_checkin_events(appid,trip_id,actor_id,kind,before_json,after_json)
    VALUES($1,$2,$3,$4,$5,$6)`,
    [appid, tripId, actorId, 'GRANT', before ? JSON.stringify(before) : null, JSON.stringify(g)],
  );
  return g;
}
