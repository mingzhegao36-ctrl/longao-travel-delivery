import { readFleetVehicles, type FleetVehicle } from './fleet-policy.js';
import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { SqlExecutor } from './database.service.js';
import type { Route, Station, Trip } from './catalog.service.js';
import {
  previewSchedule, scheduleCommand, scheduleObject, scheduleBatchId, scheduleReplay, scheduleTrip,
  type ScheduleReceipt, type ScheduleResult,
} from './catalog-schedule.js';

type ScheduleCommand = ReturnType<typeof scheduleCommand>;
export interface ScheduleData {
  routes: Route[];
  stations: Station[];
  trips: Trip[];
  vehicles?: FleetVehicle[];
}
export interface ScheduleHooks {
  before: (tx: SqlExecutor) => Promise<void>;
  after: (tx: SqlExecutor, result: ScheduleResult) => Promise<void>;
}
export function scheduleData(rows: { kind: string; body: Station | Route | Trip }[]): ScheduleData {
  return {
    routes: rows.filter(row => row.kind === 'routes').map(row => row.body as Route),
    stations: rows.filter(row => row.kind === 'stations').map(row => row.body as Station),
    trips: rows.filter(row => row.kind === 'trips').map(row => row.body as Trip),
  };
}
function prepare(command: ScheduleCommand, data: ScheduleData) {
  const preview = previewSchedule(command.input, data.routes, data.stations, data.trips, Date.now(), data.vehicles);
  if (preview.previewToken !== command.previewToken) throw new ConflictException('预览已变化，请重新预览');
  const route = data.routes.find(route => route.id === command.input.routeId)!;
  const result: ScheduleResult = {
    batchId: command.batchId,
    createdTripIds: [],
    existingTripIds: preview.candidates.filter(row => row.tripId).map(row => row.tripId!),
    skippedCount: preview.cutoffCount + preview.conflictCount,
    replayed: false,
  };
  return { preview, route, result };
}
export function localScheduleResult(db: DatabaseSync, actor: string, key: string) {
  const row = db.prepare(
    "SELECT after_json FROM catalog_audit WHERE actor_id=? AND kind='schedule-batch' AND item_id=?",
  ).get(actor, scheduleBatchId(actor, key));
  return { result: row ? (JSON.parse(String(row.after_json)) as ScheduleReceipt).result : null };
}
// Caller holds the catalog transaction for both trip writes and the receipt.
export function localSchedulePublish(db: DatabaseSync, data: ScheduleData, value: unknown, actor: string,
  write: (trip: Trip) => void) {
  const command = scheduleCommand(value, actor);
  const row = db.prepare(
    "SELECT after_json FROM catalog_audit WHERE actor_id=? AND kind='schedule-batch' AND item_id=?",
  ).get(actor, command.batchId);
  const replay = scheduleReplay(row ? JSON.parse(String(row.after_json)) as ScheduleReceipt : undefined,
    command.requestHash);
  if (replay) return replay;
  const { preview, route, result } = prepare(command, data);
  for (const candidate of preview.candidates.filter(row => row.status === 'CREATE')) {
    const trip = scheduleTrip(command.input, candidate, route, randomUUID());
    write(trip);
    result.createdTripIds.push(trip.id);
  }
  const receipt = { requestHash: command.requestHash, result, reason: command.reason };
  db.prepare('INSERT INTO catalog_audit(actor_id,kind,item_id,before_json,after_json,created_at) VALUES(?,?,?,NULL,?,?)')
    .run(actor, 'schedule-batch', command.batchId, JSON.stringify(receipt), new Date().toISOString());
  return result;
}
async function cloudReceipt(tx: SqlExecutor, appid: string, actor: string, batchId: string) {
  return (await tx.query<{ after_json: ScheduleReceipt }>(
    "SELECT after_json FROM cloud_catalog_audit WHERE appid=$1 AND actor_id=$2 AND kind='schedule-batch' AND item_id=$3",
    [appid, actor, batchId],
  )).rows[0]?.after_json;
}
export async function cloudScheduleResult(tx: SqlExecutor, appid: string, actor: string, key: string) {
  return { result: (await cloudReceipt(tx, appid, actor, scheduleBatchId(actor, key)))?.result || null };
}
// The existing app-scoped catalog lock serializes logical (route, departure) slots.
export async function cloudSchedulePublish(tx: SqlExecutor, appid: string, data: ScheduleData, value: unknown,
  actor: string, hooks?: ScheduleHooks) {
  await hooks?.before(tx);
  const key = scheduleObject(value).requestKey;
  const batchId = scheduleBatchId(actor, typeof key === 'string' ? key : '');
  const receiptBefore = await cloudReceipt(tx, appid, actor, batchId);
  const command = scheduleCommand(value, actor, !receiptBefore);
  const replay = scheduleReplay(receiptBefore, command.requestHash);
  if (replay) return replay;
  if (command.input.vehiclePlate) data.vehicles = await readFleetVehicles(tx, appid);
  const { preview, route, result } = prepare(command, data);
  for (const candidate of preview.candidates.filter(row => row.status === 'CREATE')) {
    const trip = scheduleTrip(command.input, candidate, route, randomUUID());
    await tx.query('INSERT INTO cloud_catalog_items(appid,kind,id,body) VALUES($1,$2,$3,$4)',
      [appid, 'trips', trip.id, JSON.stringify(trip)]);
    await tx.query(
      'INSERT INTO cloud_catalog_audit(appid,actor_id,kind,item_id,before_json,after_json) VALUES($1,$2,$3,$4,NULL,$5)',
      [appid, actor, 'trips', trip.id, JSON.stringify(trip)],
    );
    result.createdTripIds.push(trip.id);
  }
  const receipt = { requestHash: command.requestHash, result, reason: command.reason };
  await tx.query(
    'INSERT INTO cloud_catalog_audit(appid,actor_id,kind,item_id,before_json,after_json) VALUES($1,$2,$3,$4,NULL,$5)',
    [appid, actor, 'schedule-batch', command.batchId, JSON.stringify(receipt)],
  );
  await hooks?.after(tx, result);
  return result;
}
