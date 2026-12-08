import { BadRequestException } from '@nestjs/common';
import type { Route, Trip } from './catalog.service.js';
import type { IntervalFare } from './sale-policy.js';

export interface RoutePlan {
  checkinVersion?: number;
  name: string;
  stationIds: string[];
  intervalFares: IntervalFare[];
}
export function captureRoute(route: Route): RoutePlan {
  return { checkinVersion: route.checkinVersion ?? route.version, name: route.name, stationIds: route.stationIds, intervalFares: route.intervalFares ?? [] };
}
export function tripRoute(route: Route, trip: Trip): Route {
  return { ...route, ...(trip.routePlan ?? route.legacyPlan) };
}
export function directoryPlan(route: Route, trips: Trip[], now = Date.now()) {
  const stationIds = new Set(route.stationIds);
  const fares = new Map<string, IntervalFare>();
  const add = (fare: IntervalFare) => fares.set(fare.fromId + '/' + fare.toId, fare);
  for (const trip of trips) {
    if (trip.routeId !== route.id || !trip.enabled || trip.archivedAt || trip.suspension ||
        Date.parse(trip.stopTimes?.at(-1)?.arrivalAt ?? '') < now) continue;
    const plan = tripRoute(route, trip);
    plan.stationIds.forEach(id => stationIds.add(id));
    plan.intervalFares?.filter(fare => fare.fareFen > 0).forEach(add);
  }
  route.intervalFares?.filter(fare => fare.fareFen > 0).forEach(add);
  const ordered = [...stationIds];
  const intervalFares = [...fares.values()];
  const historicalDirections = intervalFares.filter(f => ordered.indexOf(f.fromId) > ordered.indexOf(f.toId))
    .map(f => [f.fromId, f.toId]);
  return { stationIds: ordered, intervalFares, historicalDirections };
}
export function routeTiming(stationIds: string[], value: unknown, publish: boolean, fares: IntervalFare[]) {
  if (!Array.isArray(value) || value.length !== stationIds.length ||
      value.some((minutes, i) => !Number.isInteger(minutes) || minutes < 0 || minutes > 1440 ||
        (i === 0 && minutes !== 0) || (publish && i > 0 && minutes <= value[i - 1]))) {
    throw new BadRequestException('距始发分钟须按站序填写，首站为零，上架时须逐站递增');
  }
  if (publish && fares.length !== stationIds.length * (stationIds.length - 1) / 2) {
    throw new BadRequestException('请填写全部正向区间的票价后上架');
  }
  return value as number[];
}
export function routeFields(before: Route | null, data: Record<string, unknown>, ids: string[],
  fares: IntervalFare[], publish: boolean) {
  if (publish && !fares.length && (before?.intervalFares?.length || data.publicBookingEnabled === true)) {
    throw new BadRequestException('上架前须填写正向区间票价');
  }
  const timing = data.travelMinutes ?? before?.travelMinutes;
  if (publish && timing === undefined && (data.draftOnly === false || (!before && data.publicBookingEnabled === true))) {
    throw new BadRequestException('上架前须填写各站累计行程时间');
  }
  return {
    ...(before ? { legacyPlan: before.legacyPlan ?? captureRoute(before) } : {}),
    ...(before?.draft && data.draftOnly !== false ? { draft: before.draft } : {}),
    ...(timing !== undefined ? { travelMinutes: routeTiming(ids, timing, publish, fares) } : {}),
  };
}

export function saveRouteDraft(before: Route | null, item: Route) {
  if (!before?.enabled) return item;
  return { ...before, version: item.version, updatedAt: item.updatedAt,
    checkinVersion: before.checkinVersion ?? before.version,
    draft: { ...captureRoute(item), travelMinutes: item.travelMinutes } };
}
