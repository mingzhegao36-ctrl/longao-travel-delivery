import type { DatabaseSync } from 'node:sqlite';

interface FreightPlan {
  tripId: string;
  status: string;
  merchantId: string;
  routeName?: string;
  trip: { departureAt: string };
  stops: { name?: string; arrivalAt: string }[];
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isPlan(value: unknown): value is FreightPlan {
  return record(value) && typeof value.tripId === 'string' && value.status === 'PLANNED'
    && typeof value.merchantId === 'string' && record(value.trip)
    && typeof value.trip.departureAt === 'string'
    && (value.routeName === undefined || typeof value.routeName === 'string')
    && Array.isArray(value.stops) && value.stops.length > 1
    && value.stops.every(stop => record(stop) && typeof stop.arrivalAt === 'string'
      && (stop.name === undefined || typeof stop.name === 'string'));
}

// Public booking labels only. Capacity and quote eligibility remain server checked.
export function freightBookingTrips(db: DatabaseSync, validateMerchant: (id: string) => unknown) {
  const rows = db.prepare(`
    SELECT body FROM dispatch_plans
    WHERE json_extract(body, '$.status') = 'PLANNED'
    ORDER BY start_at ASC
  `).all();
  return rows.flatMap(row => {
    const value: unknown = JSON.parse(String(row.body));
    if (!isPlan(value)) return [];
    const plan = value;
    const startAt = plan.trip?.departureAt;
    const endAt = plan.stops?.at(-1)?.arrivalAt;
    if (!startAt || !endAt || !(Date.parse(startAt) > Date.now())
      || !(Date.parse(endAt) > Date.parse(startAt))) return [];
    if (db.prepare('SELECT 1 FROM trip_suspensions WHERE trip_id = ?').get(plan.tripId)) return [];
    try {
      validateMerchant(plan.merchantId);
    } catch {
      return [];
    }
    const route = plan.routeName || [plan.stops[0]?.name, plan.stops.at(-1)?.name].filter(Boolean).join(' → ');
    if (!route) return [];
    return [{ id: plan.tripId, route, startAt, endAt }];
  });
}
