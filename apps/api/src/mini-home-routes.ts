import { BadRequestException } from '@nestjs/common';
import type { CloudCatalogService } from './cloud-catalog.service.js';
import type { SqlExecutor } from './database.service.js';
import { cloudRouteBookingAccess, readTripLegOccupancy } from './cloud-bus-storage.js';
import { scheduleData } from './catalog-schedule-store.js';
import { sale } from './sale-policy.js';

// A trip counts once if at least one priced interval is still on sale and has a seat.
export function homeRouteDirectory(catalog: CloudCatalogService) {
  return catalog.readSnapshot(async (tx, appid, rows) => {
    const { routes, stations, trips } = scheduleData(rows);
    const activeStops = stations.filter(station => !station.deleted);
    const summaries = routes.filter(route => route.enabled && !route.deleted).map(route => ({
      id: route.id, name: route.name, tripCount: 0, nextDate: '',
      bookingAccess: cloudRouteBookingAccess(route, activeStops),
    }));
    const routeById = new Map(routes.map(route => [route.id, route]));
    const summaryById = new Map(summaries.map(summary => [summary.id, summary]));
    const now = Date.now();
    const candidates = trips.flatMap(trip => {
      const route = routeById.get(trip.routeId);
      const summary = summaryById.get(trip.routeId);
      if (!route || !summary || summary.bookingAccess === 'CLOSED' || !trip.enabled || trip.salesPaused) return [];
      const offers = (route.intervalFares || []).flatMap(fare => {
        const offer = sale(route.stationIds, trip.stopTimes, route.intervalFares, fare.fromId, fare.toId, now);
        if (!offer) return [];
        const legs = route.stationIds.slice(route.stationIds.indexOf(fare.fromId), route.stationIds.indexOf(fare.toId));
        return [{ date: offer.departureAt.slice(0, 10), legs }];
      });
      return offers.length ? [{ trip, summary, offers }] : [];
    });
    // Read occupancy in bounded batches and only for trips inside the current sale window.
    for (let offset = 0; offset < candidates.length; offset += 200) {
      const batch = candidates.slice(offset, offset + 200);
      const used = await readTripLegOccupancy(tx, appid, batch.map(item => item.trip.id));
      for (const { trip, summary, offers } of batch) {
        const dates = offers.filter(offer => offer.legs.every(id => (used.get(trip.id + '/' + id) ?? 0) < trip.capacity))
          .map(offer => offer.date).sort();
        if (!dates.length) continue;
        summary.tripCount++;
        if (!summary.nextDate || dates[0] < summary.nextDate) summary.nextDate = dates[0];
      }
    }
    return { summaries, archived: new Set(routes.filter(route => route.deleted).map(route => route.id)) };
  });
}

export async function homeRouteSummaries(catalog: CloudCatalogService) {
  return (await homeRouteDirectory(catalog)).summaries;
}

export async function validateFeaturedRoutes(tx: SqlExecutor, appid: string, value: unknown): Promise<string[]> {
  if (!Array.isArray(value) || value.length > 5
    || value.some(id => typeof id !== 'string' || !id)
    || new Set(value).size !== value.length) {
    throw new BadRequestException('热门直通车须为不重复的线路数组，最多选择5条');
  }
  if (!value.length) return [];
  const slots = value.map((_, index) => '$' + (index + 2)).join(',');
  const rows = (await tx.query<{ id: string }>(
    `SELECT id FROM cloud_catalog_items WHERE appid=$1 AND kind='routes' AND id IN (${slots})
       AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(body,'$.deleted')), 'false') <> 'true' FOR UPDATE`,
    [appid, ...value],
  )).rows;
  if (value.some(id => !rows.some(row => row.id === id))) {
    throw new BadRequestException('热门直通车线路不存在，请重新载入');
  }
  return value;
}
