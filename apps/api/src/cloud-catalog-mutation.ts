import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from './database.service.js';
import type { Route, Station, Trip } from './catalog.service.js';
import { assertTripSlot, liveTripsFor, setCatalogState, type CatalogRow, type Item, type Kind } from './catalog-operation-policy.js';
import { scheduleData } from './catalog-schedule-store.js';
import { vehiclePlate } from './catalog-schedule.js';
import { checkFleetTrip } from './fleet-policy.js';
import { guardRouteEdit, planRouteDelete } from './route-delete-policy.js';
import { guardStationEdit, planStationDelete, rejectArchived } from './station-delete-policy.js';
import { stationCoordinates } from './station-coordinates.js';
import { cutoffBeforeDeparture } from './ticket-sale-settings.js';
import { validateFares, validateSchedule, type IntervalFare, type StopTime } from './sale-policy.js';
import { assertNoLiveTripOccupancy, assertNoUnsettledOrdersForTrips } from './cloud-ticketing-read-port.js';
import { cloudSegments } from './cloud-bus-storage.js';

type Base = Pick<Item, 'id' | 'enabled' | 'version' | 'updatedAt'>;
type Form = Record<string, unknown>;

function text(v: unknown, label: string, max: number, optional = false) {
  if (typeof v !== 'string' || (!optional && !v.trim()) || v.trim().length > max) throw new BadRequestException(`${label}格式或长度不正确`);
  return v.trim();
}
function integer(v: unknown, label: string, min: number, max: number) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) throw new BadRequestException(`${label}须为${min}至${max}的整数`);
  return v;
}

function findItem<T extends Item>(rows: CatalogRow[], kind: Kind, id: string): T {
  const row = rows.find(row => row.kind === kind && row.body.id === id);
  if (!row) throw new NotFoundException('关联资料不存在');
  return row.body as T;
}

function buildStationItem(base: Base, data: Form, rows: CatalogRow[], id?: string): Station {
  const name = text(data.name, '站点名称', 40);
  const duplicate = rows.some(row => row.kind === 'stations' && row.body.id !== id
    && !(row.body as Station).deleted && (row.body as Station).name === name);
  if (duplicate) throw new ConflictException('站点名称已存在');
  return {
    ...base, ...stationCoordinates(data), name,
    address: text(data.address ?? '', '集合地址', 160, true),
    guidance: text(data.guidance ?? '', '站点指引', 500, true),
  };
}

function buildRouteItem(base: Base, data: Form, rows: CatalogRow[], before: Route | null): Route {
  const ids = data.stationIds;
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 30 || ids.some(id => typeof id !== 'string')
    || new Set(ids).size !== ids.length) throw new BadRequestException('线路须包含2至30个不重复的有序站点');
  const stations = ids.map(id => findItem<Station>(rows, 'stations', id));
  rejectArchived(stations);
  if (base.enabled && stations.some(s => !s.enabled)) throw new BadRequestException('请先启用线路中的全部站点');
  if (before && JSON.stringify(before.stationIds) !== JSON.stringify(ids)
    && rows.some(r => r.kind === 'trips' && (r.body as Trip).routeId === before.id && r.body.enabled)) {
    throw new ConflictException('请先停用关联班次再调整站序');
  }
  const intervalFares = (data.intervalFares ?? []) as IntervalFare[];
  validateFares(ids, intervalFares);
  return { ...base, name: text(data.name, '线路名称', 60), stationIds: ids, intervalFares };
}

function buildTripItem(base: Base, data: Form, rows: CatalogRow[], previous: Trip | null): Trip {
  const routeId = text(data.routeId, '所属线路', 80);
  const route = findItem<Route>(rows, 'routes', routeId);
  if (route.deleted) throw new ConflictException('线路已删除');
  if (base.enabled && (!route.enabled || route.stationIds.some(id => !findItem<Station>(rows, 'stations', id).enabled))) {
    throw new BadRequestException('请先启用所属线路及全部站点');
  }
  const stopTimes = data.stopTimes as StopTime[];
  validateSchedule(route.stationIds, stopTimes);
  const departureAt = stopTimes[0]!.departureAt;
  const unchangedSchedule = previous?.enabled && previous.routeId === routeId && previous.stopTimes?.length === stopTimes.length
    && stopTimes.every((stop, index) => {
      const prior = previous.stopTimes?.[index];
      return prior?.stationId === stop.stationId && prior.arrivalAt === stop.arrivalAt && prior.departureAt === stop.departureAt;
    });
  if (base.enabled && !unchangedSchedule && (Date.parse(stopTimes[stopTimes.length - 2]!.departureAt) - cutoffBeforeDeparture() <= Date.now()
    || Date.parse(departureAt) > Date.now() + 366 * 86400000)) {
    throw new BadRequestException('启用班次须未到停售时间且始发不超过366天');
  }
  const cutoffAt = new Date(Date.parse(departureAt) - cutoffBeforeDeparture() + 28800000).toISOString().slice(0, 19) + '+08:00';
  return {
    ...base, routeId, departureAt, cutoffAt, stopTimes,
    fareFen: integer(data.fareFen, '参考票价', 0, 10000000),
    capacity: integer(data.capacity, '计划容量', 1, 200),
    vehiclePlate: vehiclePlate(data.vehiclePlate ?? previous?.vehiclePlate),
  };
}

function schedule(times?: StopTime[]) {
  return JSON.stringify(times?.map(stop => [stop.stationId, stop.arrivalAt, stop.departureAt]));
}

async function assertEditableOccupancy(tx: SqlExecutor, appid: string, kind: Kind, before: Item | null, item: Item, rows: CatalogRow[]) {
  if (!before || process.env.BUS_ORDER_STORE !== 'mysql') return;
  const affected = kind === 'routes' ? scheduleData(rows).trips.filter(trip => trip.routeId === before.id)
    : kind === 'trips' ? [before as Trip] : [];
  for (const trip of affected) {
    const route = findItem<Route>(rows, 'routes', trip.routeId);
    const segments = await cloudSegments(tx, appid, trip.id, route.stationIds, trip.capacity);
    if (!segments.some(segment => segment.occupied > 0)) continue;
    if (kind === 'routes' && JSON.stringify((item as Route).stationIds) !== JSON.stringify(route.stationIds)) {
      throw new ConflictException('存在有效预留或已售座位，不能调整站序');
    }
    if (kind === 'trips') {
      const next = item as Trip;
      if (next.routeId !== trip.routeId || schedule(next.stopTimes) !== schedule(trip.stopTimes)) {
        throw new ConflictException('存在有效订单，不能更换线路或时刻');
      }
      if (segments.some(segment => segment.occupied > next.capacity)) throw new ConflictException('容量不得低于任一路段有效占用');
    }
  }
}

export async function prepareCatalogItem(tx: SqlExecutor, appid: string, rows: CatalogRow[], kind: Kind,
  id: string | undefined, data: Form, enabled: boolean) {
  const before = id ? findItem(rows, kind, id) : null;
  if (kind === 'routes') guardRouteEdit(data, before as Route | null);
  if (kind === 'stations') guardStationEdit(data, before as Station | null);
  if (kind === 'trips' && (before as Trip | null)?.suspension) {
    throw new ConflictException('已正式停运的班次不可修改，重新运营请另建班次');
  }
  if (before && data.version !== before.version) throw new ConflictException('数据已被更新，请刷新后重试');
  const base = { id: id || randomUUID(), enabled, version: (before?.version || 0) + 1, updatedAt: new Date().toISOString() };
  let item: Item;
  if (kind === 'stations') item = buildStationItem(base, data, rows, id);
  else if (kind === 'routes') item = buildRouteItem(base, data, rows, before as Route | null);
  else item = buildTripItem(base, data, rows, before as Trip | null);
  setCatalogState(before, item, data.salesPaused, data.hiddenFromPublic, data.publicBookingEnabled);
  if (kind === 'trips' || (before?.enabled && !item.enabled)) {
    const { trips, routes } = scheduleData(rows);
    if (kind === 'trips') {
      assertTripSlot(item as Trip, trips, before as Trip | null);
      await checkFleetTrip(tx, appid, item as Trip);
    }
    if (before?.enabled && !item.enabled) {
      await assertNoLiveTripOccupancy(tx, appid, liveTripsFor(kind, before.id, routes, trips));
    }
  }
  await assertEditableOccupancy(tx, appid, kind, before, item, rows);
  return { before, item };
}

export async function prepareCatalogArchive(tx: SqlExecutor, appid: string, rows: CatalogRow[],
  kind: 'routes' | 'stations', id: string, version: number) {
  const { stations, routes, trips } = scheduleData(rows);
  if (kind === 'routes') {
    const before = routes.find(route => route.id === id);
    return { before, item: planRouteDelete(before, version, trips) };
  }
  const before = stations.find(station => station.id === id);
  const plan = planStationDelete(before, version, routes, trips);
  await assertNoUnsettledOrdersForTrips(tx, appid, plan.affected);
  await assertNoLiveTripOccupancy(tx, appid, plan.live, true);
  return { before, item: plan.item };
}
