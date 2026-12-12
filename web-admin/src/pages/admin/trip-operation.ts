import type { Route, Trip } from '@/lib/longao/types';

export function peakOccupancy(trip: Trip) {
  return trip.segments?.length ? Math.max(...trip.segments.map(s => s.occupied)) : undefined;
}

export function tripSaleState(t: Trip, route?: Route, cutoffMinutes = 5, now = Date.now()) {
  if (t.cancelledAt || t.suspension) return '已取消';
  const last = t.stopTimes?.at(-2)?.departureAt ?? t.departureAt;
  if (Date.parse(last) - cutoffMinutes * 60000 <= now) return '已截售';
  if (!route?.enabled || route.publicBookingEnabled === false || route.hiddenFromPublic || route.salesPaused) return '线路下架';
  if (t.salesPaused || !t.enabled) return '已停售';
  const ids = t.routePlan?.stationIds ?? route.stationIds;
  const fares = t.routePlan?.intervalFares ?? route.intervalFares;
  if (!ids || !fares) return t.segments?.every(s => s.remaining === 0) ? '已售罄' : '可售';
  let open = false;
  for (const fare of fares) {
    const from = ids.indexOf(fare.fromId);
    const to = ids.indexOf(fare.toId);
    if (fare.fareFen <= 0 || from < 0 || to <= from) continue;
    const departure = t.stopTimes?.[from]?.departureAt;
    if (!departure || Date.parse(departure) - cutoffMinutes * 60000 <= now) continue;
    open = true;
    if (!t.segments || t.segments.slice(from, to).every(s => s.remaining > 0)) return '可售';
  }
  return open ? '已售罄' : '已截售';
}

export function shiftedStops(trip: Trip, time: string) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw Error('请选择有效始发时刻。');
  const origin = Date.parse(trip.departureAt);
  const local = new Date(origin + 28800000).toISOString();
  if (time === local.slice(11, 16)) return trip.stopTimes;
  const offset = Date.parse(local.slice(0, 10) + 'T' + time + local.slice(16, 23) + '+08:00') - origin;
  const shift = (value: string) => new Date(Date.parse(value) + offset + 28800000).toISOString().slice(0,19) + '+08:00';
  return trip.stopTimes.map(s => ({ stationId: s.stationId, arrivalAt: shift(s.arrivalAt), departureAt: shift(s.departureAt) }));
}
