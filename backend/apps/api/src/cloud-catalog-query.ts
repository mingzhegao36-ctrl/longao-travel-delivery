import { tripRoute, directoryPlan } from './trip-route-plan.js';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { SqlExecutor } from './database.service.js';
import type { CatalogRow } from './catalog-operation-policy.js';
import type { Station, Route, Trip } from './catalog.service.js';
import { routeDirectory } from './route-delete-policy.js';
import { stationDirectory } from './station-delete-policy.js';
import { scheduleData } from './catalog-schedule-store.js';
import { routePublicSalesEnabled } from './bus-booking-access.js';
import { cloudBookingEnabled, cloudRouteBookingAccess, cloudSegments } from './cloud-bus-storage.js';
import { businessDate, sale } from './sale-policy.js';
import { presaleEnd, ticketSaleSettings, withSaleSettings } from './ticket-sale-settings.js';

type IncludeInventory = (trip: Trip, route: Route) => boolean;
export async function catalogOverview(executor: SqlExecutor, appid: string, rows: CatalogRow[], includeInventory: IncludeInventory) {
  const { stations, archivedStationNames } = stationDirectory(rows.filter(r => r.kind === 'stations').map(r => r.body as Station));
  const directory = routeDirectory(scheduleData(rows).routes);
  const routes = directory.routes.map(route => ({
    ...route,
    publicBookingEnabled: routePublicSalesEnabled(route),
    available:
      route.enabled &&
      route.stationIds.every(id => stations.some(s => s.id === id && s.enabled)),
  }));
  const trips: Array<Trip & { segments?: Awaited<ReturnType<typeof cloudSegments>> }> = [];
  // Keep per-request database work bounded after removing the transaction:
  // Promise.all over every trip can overflow the shared pool's wait queue.
  for (const row of rows.filter(r => r.kind === 'trips')) {
    const trip = row.body as Trip;
    if (trip.archivedAt) continue;
    const current = routes.find(x => x.id === trip.routeId);
    const route = current && tripRoute(current, trip);
    const segmentData = process.env.BUS_ORDER_STORE === 'mysql' && route && includeInventory(trip, route)
      ? { segments: await cloudSegments(executor, appid, trip.id, route.stationIds, trip.capacity) }
      : {};
    trips.push({ ...trip, ...segmentData });
  }
  return {
    stations, archivedStationNames, archivedRouteNames: directory.archivedRouteNames, routes, trips,
    saleSettings: ticketSaleSettings(), dataMode: 'mysql-directory', bookingEnabled: cloudBookingEnabled(),
  };
}

type Overview = Awaited<ReturnType<typeof catalogOverview>>;
function routesFrom(data: Overview) {
  return data.routes.filter(r => r.available && !r.hiddenFromPublic).map(r => {
    const directory = directoryPlan(r, data.trips);
    const offers = data.trips.filter(t => t.enabled && !t.salesPaused && !t.suspension && t.routeId === r.id)
      .map(t => {
        const plan = tripRoute(r, t);
        return { offers: (plan.intervalFares ?? []).map(f =>
          sale(plan.stationIds, t.stopTimes, plan.intervalFares, f.fromId, f.toId)).filter(o => o !== null) };
      }).filter(t => t.offers.length);
    const bookingAccess = cloudRouteBookingAccess(r, data.stations);
    return {
      id: r.id, name: r.name, stations: directory.stationIds.flatMap(id => data.stations.filter(s => s.id === id)),
      intervalFares: directory.intervalFares, historicalDirections: directory.historicalDirections,
      nextDate: offers.flatMap(t => t.offers.map(o => o.boardingDate)).sort()[0] || '',
      tripCount: offers.length, bookingAccess, bookingEnabled: bookingAccess !== 'CLOSED',
    };
  });
}

export function buildPublicRoutes(data: Overview) {
  return withSaleSettings(data.saleSettings, () => {
    const routes = routesFrom(data);
    return {
      routes, today: businessDate(Date.now()), endDate: businessDate(presaleEnd(Date.now())),
      dataMode: data.dataMode, bookingEnabled: routes.some(route => route.bookingEnabled),
      paymentEnabled: process.env.CLOUD_TICKETING_ENABLED === 'true' && process.env.WECHAT_PAY_ENABLED === 'true',
    };
  });
}

export async function queryRouteTrips(overview: (includeInventory: IncludeInventory) => Promise<Overview>,
  routeId: string, date: unknown, from: unknown, to: unknown) {
  const data = await overview((trip, route) => {
    if (!trip.enabled || !route.enabled || trip.routeId !== routeId) return false;
    const offer = sale(route.stationIds, trip.stopTimes, route.intervalFares, String(from), String(to));
    return offer?.boardingDate === date;
  });
  return withSaleSettings(data.saleSettings, () => {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))
      || new Date(date).toISOString().slice(0, 10) !== date || date < businessDate(Date.now())
      || date > businessDate(presaleEnd(Date.now()))) {
      throw new BadRequestException('请选择预售窗口内的有效日期');
    }
    const route = routesFrom(data).find(r => r.id === routeId);
    if (!route) throw new NotFoundException('线路或站点已停用');
    const start = route.stations.findIndex(s => s.id === from);
    const end = route.stations.findIndex(s => s.id === to);
    if (start < 0 || end < 0 || (end <= start && !route.historicalDirections.some(([a,b]) => a === from && b === to))) throw new BadRequestException('请选择正向区间');
    const source = data.routes.find(r => r.id === routeId)!;
    const trips = data.trips.filter(t => t.enabled && !t.suspension && t.routeId === routeId).flatMap(t => {
      const plan = tripRoute(source, t);
      const tripAccess = cloudRouteBookingAccess(plan, data.stations);
      const offer = sale(plan.stationIds, t.stopTimes, plan.intervalFares, String(from), String(to));
      return offer && offer.boardingDate === date ? [{
        id: t.id, ...offer, vehiclePlate: t.vehiclePlate || '', originDepartureAt: t.departureAt,
        remaining: t.segments ? Math.min(...t.segments.slice(plan.stationIds.indexOf(String(from)),
          plan.stationIds.indexOf(String(to))).map(s => s.remaining)) : null,
        salesPaused: !!(t.salesPaused || source.salesPaused || route.stations.some(station => station.salesPaused)),
        bookingEnabled: !t.salesPaused && tripAccess !== 'CLOSED',
        bookingAccess: t.salesPaused ? 'CLOSED' : tripAccess,
      }] : [];
    }).sort((a, b) => a.departureAt.localeCompare(b.departureAt));
    return {
      route, date, from, to, trips, dataMode: data.dataMode,
      bookingEnabled: route.bookingEnabled, bookingAccess: route.bookingAccess,
      paymentEnabled: process.env.CLOUD_TICKETING_ENABLED === 'true' && process.env.WECHAT_PAY_ENABLED === 'true',
    };
  });
}

export async function buildOrderSelection(tx: SqlExecutor, appid: string, rows: CatalogRow[], tripId: string, fromId: string, toId: string) {
  const trip = rows.find(row => row.kind === 'trips' && row.body.id === tripId)?.body as Trip | undefined;
  const current = rows.find(row => row.kind === 'routes' && row.body.id === trip?.routeId)?.body as Route | undefined;
  const route = current && trip && tripRoute(current, trip);
  if (!trip?.enabled || trip.archivedAt || trip.suspension || !route?.enabled) throw new ConflictException('班次或线路已停用');
  const stations = route.stationIds.map(id => rows.find(row => row.kind === 'stations' && row.body.id === id)?.body as Station | undefined);
  if (stations.some(s => !s?.enabled)) throw new ConflictException('站点已停用');
  const fromIndex = route.stationIds.indexOf(fromId);
  const toIndex = route.stationIds.indexOf(toId);
  if (fromIndex < 0 || toIndex <= fromIndex) throw new BadRequestException('请选择有效正向区间');
  const offer = sale(route.stationIds, trip.stopTimes, route.intervalFares, fromId, toId);
  if (!offer) throw new ConflictException('区间未配置、超出预售窗口或上车站已停售');
  const snapshot = {
    tripId, vehiclePlate: trip.vehiclePlate || '', routeId: route.id, routeName: route.name,
    departureAt: offer.departureAt, arrivalAt: offer.arrivalAt, originDepartureAt: trip.departureAt,
    cutoffAt: offer.cutoffAt, referenceFareFen: offer.fareFen, from: stations[fromIndex]!, to: stations[toIndex]!,
  };
  const selectionVersion = createHash('sha256').update(JSON.stringify({
    snapshot, tripVersion: trip.version, routeVersion: route.version, stations: stations.map(s => [s!.id, s!.version]),
  })).digest('hex');
  const segments = (await cloudSegments(tx, appid, tripId, route.stationIds, trip.capacity)).slice(fromIndex, toIndex);
  if (trip.salesPaused || route.salesPaused || route.hiddenFromPublic || stations.some(station => station?.salesPaused)) {
    throw new ConflictException('该班次、线路或站点已暂停新售');
  }
  const bookingAccess = cloudRouteBookingAccess(route, stations as Station[]);
  return {
    ...snapshot, selectionVersion, remaining: Math.min(...segments.map(s => s.remaining)), segments,
    dataMode: 'mysql-orders' as const, bookingEnabled: bookingAccess !== 'CLOSED', bookingAccess,
    paymentEnabled: process.env.CLOUD_TICKETING_ENABLED === 'true' && process.env.WECHAT_PAY_ENABLED === 'true',
  };
}

export async function readCatalogOverviewCounts(db: SqlExecutor, appid: string) {
  return (await db.query<{ kind: string; total: unknown }>(
    `SELECT kind,COUNT(*) AS total FROM cloud_catalog_items WHERE appid=$1
     AND kind IN ('routes','trips','vehicles')
     AND (kind='vehicles' OR JSON_EXTRACT(body,'$.enabled')=true) GROUP BY kind`, [appid],
  )).rows;
}
