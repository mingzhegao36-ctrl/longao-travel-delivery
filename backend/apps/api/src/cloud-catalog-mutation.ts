import { captureRoute, saveRouteDraft, routeFields, tripRoute } from './trip-route-plan.js';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from './database.service.js';
import type { Route, Station, Trip } from './catalog.service.js';
import { assertTripSlot, liveTripsFor, setCatalogState, type CatalogRow, type Item, type Kind } from './catalog-operation-policy.js';
import { scheduleData } from './catalog-schedule-store.js';
import { vehiclePlate } from './catalog-schedule.js';
import { checkAssignedDriver } from './checkin-schedule-read-port.js';
import { checkFleetTrip } from './fleet-policy.js';
import { guardRouteEdit, planRouteDelete } from './route-delete-policy.js';
import { guardStationEdit, planStationDelete, rejectArchived } from './station-delete-policy.js';
import { stationCoordinates } from './station-coordinates.js';
import { cutoffBeforeDeparture } from './ticket-sale-settings.js';
import { validateFares, validateSchedule, type IntervalFare, type StopTime } from './sale-policy.js';
import { hasTripOrders, assertNoLiveTripOccupancy, assertNoUnsettledOrdersForTrips } from './cloud-ticketing-read-port.js';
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
  const city = text(data.city ?? (rows.find(row => row.body.id === id)?.body as Station)?.city ?? '', '城市', 40, true);
  const normalize = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const duplicate = rows.some(row => row.kind === 'stations' && row.body.id !== id
    && !(row.body as Station).deleted && normalize((row.body as Station).name) === normalize(name) && normalize((row.body as Station).city ?? '') === normalize(city));
  if (duplicate) throw new ConflictException('站点名称已存在');
  return {
    ...base, ...stationCoordinates(data), name, city,
    address: text(data.address ?? '', '集合地址', 160, true),
    guidance: text(data.guidance ?? '', '站点指引', 500, true),
  };
}

function buildRouteItem(base: Base, data: Form, rows: CatalogRow[], before: Route | null): Route {
  const ids = data.stationIds;
  if (!Array.isArray(ids) || ids.length < (data.draftOnly === true && !base.enabled ? 1 : 2) || ids.length > 30 || ids.some(id => typeof id !== 'string')
    || new Set(ids).size !== ids.length) throw new BadRequestException('线路须包含2至30个不重复的有序站点');
  const stations = ids.map(id => findItem<Station>(rows, 'stations', id));
  rejectArchived(stations);
  if (base.enabled && stations.some(s => !s.enabled)) throw new BadRequestException('请先启用线路中的全部站点');
  const intervalFares = (data.intervalFares ?? []) as IntervalFare[];
  validateFares(ids, intervalFares);
  return { ...base, name: text(data.name, '线路名称', 60), stationIds: ids, intervalFares,
    ...routeFields(before, data, ids, intervalFares, base.enabled) };
}

function buildTripItem(base: Base, data: Form, rows: CatalogRow[], previous: Trip | null): Trip {
  const routeId = text(data.routeId, '所属线路', 80);
  const current = findItem<Route>(rows, 'routes', routeId);
  const route = previous?.routeId === routeId ? tripRoute(current, previous) : current;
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
    )) {
    throw new BadRequestException('启用班次须未到停售时间');
  }
  const cutoffAt = new Date(Date.parse(departureAt) - cutoffBeforeDeparture() + 28800000).toISOString().slice(0, 19) + '+08:00';
  return {
    ...base, routePlan: captureRoute(route), routeId, departureAt, cutoffAt, stopTimes,
    fareFen: integer(data.fareFen, '参考票价', 0, 10000000),
    capacity: integer(data.capacity, '计划容量', 1, 200),
    vehiclePlate: vehiclePlate(data.vehiclePlate ?? previous?.vehiclePlate),
  };
}

function schedule(times?: StopTime[]) {
  return JSON.stringify(times?.map(stop => [stop.stationId, stop.arrivalAt, stop.departureAt]));
}

async function assertEditableOccupancy(tx: SqlExecutor, appid: string, kind: Kind, before: Item | null, item: Item, rows: CatalogRow[]) {
  if (!before || kind !== 'trips' || process.env.BUS_ORDER_STORE !== 'mysql') return;
  const trip = before as Trip;
  const next = item as Trip;
  if ((next.routeId !== trip.routeId || next.fareFen !== trip.fareFen || schedule(next.stopTimes) !== schedule(trip.stopTimes))
      && await hasTripOrders(tx, appid, trip.id)) {
    throw new ConflictException('存在历史订单，不能更换线路、时刻或成交票价');
  }
  if (next.capacity < trip.capacity) {
    const route = findItem<Route>(rows, 'routes', trip.routeId);
    const segments = await cloudSegments(tx, appid, trip.id, route.stationIds, trip.capacity);
    if (segments.some(segment => segment.occupied > next.capacity)) throw new ConflictException('容量不得低于整班已售与锁座合计');
  }
}

export async function prepareCatalogItem(tx: SqlExecutor, appid: string, rows: CatalogRow[], kind: Kind,
  id: string | undefined, data: Form, enabled: boolean, dispatch = false) {
  const before = id ? findItem(rows, kind, id) : null;
  if (kind === 'routes') guardRouteEdit(data, before as Route | null);
  if (kind === 'stations') guardStationEdit(data, before as Station | null);
  if (kind === 'trips' && ((before as Trip | null)?.suspension || (before as Trip | null)?.cancelledAt)) {
    throw new ConflictException('已正式停运的班次不可修改，重新运营请另建班次');
  }
  if (before && data.version !== before.version) throw new ConflictException('数据已被更新，请刷新后重试');
  const base = { id: id || randomUUID(), enabled, version: (before?.version || 0) + 1, updatedAt: new Date().toISOString() };
  let item: Item;
  if (kind === 'stations') item = buildStationItem(base, data, rows, id);
  else if (kind === 'routes') item = buildRouteItem(base, data, rows, before as Route | null);
  else item = buildTripItem(base, data, rows, before as Trip | null);
  setCatalogState(before, item, data.salesPaused, data.hiddenFromPublic, data.publicBookingEnabled);
  if (kind === 'routes' && data.draftOnly === true && !enabled) item = saveRouteDraft(before as Route | null, item as Route);
  if (kind === 'trips' || (before?.enabled && !item.enabled)) {
    const { trips, routes } = scheduleData(rows);
    if (kind === 'trips') {
      const trip = item as Trip;
      const old = before as Trip | null;
      const cutoff = (t: Trip) => Date.parse(t.stopTimes?.at(-2)?.departureAt ?? t.departureAt) - cutoffBeforeDeparture();
      if ((dispatch || data.cancelEmpty === true || data.manageTrip === true) && (!old || cutoff(old) <= Date.now() || cutoff(trip) <= Date.now())) {
        throw new ConflictException('已截售的班次不能调整车务或取消');
      }
      if (data.cancelEmpty === true) {
        if (enabled || !old || dispatch || old.routeId !== trip.routeId || schedule(old.stopTimes) !== schedule(trip.stopTimes)) {
          throw new BadRequestException('请选择原班次取消');
        }
        await assertNoLiveTripOccupancy(tx, appid, [old], true);
        trip.cancelledAt = new Date().toISOString();
        trip.salesPaused = true;
      }
      if (trip.enabled && !trip.salesPaused && (!old || !old.enabled || old.salesPaused)) {
        if (old && cutoff(old) <= Date.now()) throw new ConflictException('已过截售时间，不能恢复开售');
        const route = findItem<Route>(rows, 'routes', trip.routeId);
        if (route.hiddenFromPublic || (data.manageTrip === true && route.salesPaused)) throw new ConflictException('所属线路下架，不能恢复开售');
      }
      assertTripSlot(trip, trips, old);
      await checkFleetTrip(tx, appid, item as Trip);
      if (before && !dispatch && item.enabled && (!before.enabled || schedule((before as Trip).stopTimes) !== schedule((item as Trip).stopTimes))) {
        await checkAssignedDriver(tx, appid, item as Trip, trips);
      }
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
