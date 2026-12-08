import { ConflictException } from '@nestjs/common';
import type { SqlExecutor } from './database.service.js';
import { checkinReadiness } from './checkin-readiness.js';
import { saveCheckinGrant, saveCheckinPlan, type CheckinItems } from './cloud-checkin-arrange.js';
import { loadCloudIdentities } from './cloud-checkin-identity.js';
import type { Trip } from './catalog.service.js';

export const dispatchEnabled = () => process.env.CLOUD_CHECKIN_ENABLED === 'true'
  && process.env.CLOUD_TICKETING_ENABLED === 'true';

export async function dispatchLabels(tx: SqlExecutor, appid: string): Promise<Map<string, string>> {
  if (!dispatchEnabled()) return new Map();
  const plans = (await tx.query<{ trip_id: string; account_id: string }>(
    "SELECT trip_id,JSON_UNQUOTE(JSON_EXTRACT(body,'$.driverAccountId')) AS account_id FROM cloud_checkin_plans WHERE appid=$1 AND driver_id<>''",
    [appid],
  )).rows;
  if (!plans.length) return new Map();
  const users = await loadCloudIdentities(tx, appid, [...new Set(plans.map(p => p.account_id).filter(Boolean))]);
  const names = new Map(users.map(person => [person.id, person.userProfile?.nickname || person.name]));
  return new Map(plans.map(p => [p.trip_id, names.get(p.account_id) || '已安排司机']));
}

export async function dispatchTrip(tx: SqlExecutor, appid: string, items: CheckinItems, trip: Trip,
  actor: string, command: { token: string; driver: string }, reason: string) {
  if (!dispatchEnabled()) throw new ConflictException('司机调度尚未开启');
  const state = await checkinReadiness(tx, appid, items, trip.id, true);
  if (state.view.token !== command.token) throw new ConflictException('车务安排已变化，请重新打开班次');
  const nextItems = items.map(row => row.kind === 'trips' && row.body.id === trip.id ? { ...row, body: trip } : row);
  if (Boolean(trip.vehiclePlate) !== Boolean(command.driver)) throw new ConflictException('请选择车辆及司机，或将两项都设为待调度');
  if (!command.driver) {
    if (!state.plan?.driverAccountId) return;
    const former = state.plan;
    // Keep a versioned, unassigned plan so stale grants cannot revive after a later reassignment.
    const cleared = { ...former, driverId: '', merchantId: '', driverAccountId: '', merchantAccountId: '',
      version: former.version + 1, reason, updatedAt: new Date().toISOString() };
    await tx.query("UPDATE cloud_checkin_plans SET version=$1,driver_id='',merchant_id='',updated_ms=$2,body=$3 WHERE appid=$4 AND trip_id=$5",
      [cleared.version, Date.now(), JSON.stringify(cleared), appid, trip.id]);
    await tx.query('INSERT INTO cloud_checkin_events(appid,trip_id,actor_id,kind,before_json,after_json) VALUES($1,$2,$3,$4,$5,$6)',
      [appid, trip.id, actor, 'PLAN', JSON.stringify(former), JSON.stringify(cleared)]);
    return;
  }
  const driver = state.view.drivers.find(d => d.accountId === command.driver);
  if (!driver) throw new ConflictException('所选司机或承运商资格已变化');
  const previous = state.grants.find(g => g.role === 'DRIVER' && g.userId === command.driver);
  const stations = state.view.assignedStations.length ? state.view.assignedStations : state.view.stops.map(s => s.id);
  if (!stations.length) throw new ConflictException('当前班次没有可调度的上车站');
  const plan = await saveCheckinPlan(tx, appid, nextItems, actor, trip.id, {
    version: state.plan?.version || 0, tripVersion: trip.version, driverId: driver.driverId, merchantId: driver.merchantId, reason,
  });
  await saveCheckinGrant(tx, appid, nextItems, actor, trip.id, {
    userId: command.driver, role: 'DRIVER', enabled: true, version: previous?.version || 0,
    planVersion: plan.version, stationIds: stations, reason,
  });
}
