import { requireNoTripReferences } from './trip-reference-storage.js';
import { ConflictException } from '@nestjs/common';
import type { Trip } from './catalog.service.js';
import type { SqlExecutor } from './database.service.js';
import { activeTripWindow } from './trip-window.js';

export async function assertDriverWindow(tx: SqlExecutor, appid: string, driverId: string, trip: Trip, trips: Trip[]) {
  const assigned = await tx.query<{ trip_id: string }>(
    'SELECT trip_id FROM cloud_checkin_plans WHERE appid=$1 AND driver_id=$2 AND trip_id<>$3',
    [appid, driverId, trip.id],
  );
  const otherIds = new Set(assigned.rows.map(row => row.trip_id));
  if (trips.some(other => otherIds.has(other.id) &&
      activeTripWindow(other, trip.departureAt, trip.stopTimes?.at(-1)?.arrivalAt ?? trip.departureAt))) {
    throw new ConflictException('该司机已有重叠行程');
  }
}

export async function checkAssignedDriver(tx: SqlExecutor, appid: string, trip: Trip, trips: Trip[]) {
  if (process.env.BUS_ORDER_STORE !== 'mysql' || process.env.CLOUD_TICKETING_ENABLED !== 'true'
      || process.env.CLOUD_CHECKIN_ENABLED !== 'true') return;
  const plan = await tx.query<{ driver_id: string }>(
    'SELECT driver_id FROM cloud_checkin_plans WHERE appid=$1 AND trip_id=$2', [appid, trip.id],
  );
  const driver = plan.rows[0]?.driver_id;
  if (driver) await assertDriverWindow(tx, appid, driver, trip, trips);
}

export function assertTripHasNoDispatchHistory(tx: SqlExecutor, appid: string, tripId: string) {
  const required = process.env.CLOUD_CHECKIN_ENABLED === 'true' && process.env.CLOUD_TICKETING_ENABLED === 'true';
  return requireNoTripReferences(tx, appid, tripId, [
    { table: 'cloud_checkins', required, reason: '该班次已有核销记录，不能永久删除' },
    { table: 'cloud_checkin_plans', required, reason: '该班次已有调度安排记录，不能永久删除' },
    { table: 'cloud_checkin_grants', required, reason: '该班次已有核销授权记录，不能永久删除' },
    { table: 'cloud_checkin_events', required, reason: '该班次已有调度或核销操作记录，不能永久删除' },
  ]);
}
