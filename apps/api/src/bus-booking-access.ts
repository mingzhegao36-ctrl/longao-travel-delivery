import type { Route, Station } from './catalog.service.js';

export type BookingAccess = 'PUBLIC' | 'TEST_ONLY' | 'CLOSED';
type Environment = Record<string, string | undefined>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const testMarker = /测试|演示|模拟|联调|非真实|非运营|非正式|test|demo|fixture|mock|sandbox/i;

// Legacy routes without a stored choice retain the exact-ID deployment allowlist.
// Once the administrator saves a choice, that boolean takes precedence.
export function publicBookingRouteIds(env: Environment = process.env): string[] {
  const raw = env.BUS_PUBLIC_ROUTE_IDS?.trim();
  if (!raw) {
    return [];
  }
  const values = raw.split(',').map(value => value.trim());
  if (values.some(value => !uuid.test(value))) {
    return [];
  }
  return [...new Set(values.map(value => value.toLowerCase()))];
}

function testOwners(env: Environment) {
  return (env.BUS_TEST_OWNER_IDS || '').split(',').map(value => value.trim()).filter(Boolean);
}

export function bookingAccessConfigured(env: Environment = process.env) {
  return env.BUS_BOOKING_ENABLED === 'true';
}

export function routePublicSalesEnabled(route: Route, env: Environment = process.env) {
  if (route.publicBookingEnabled !== undefined) {
    return route.publicBookingEnabled === true;
  }
  return publicBookingRouteIds(env).includes(route.id.toLowerCase());
}

export function routeBookingAccess(route: Route | undefined, stations: Station[],
  env: Environment = process.env): BookingAccess {
  if (env.BUS_BOOKING_ENABLED !== 'true' || !route?.enabled || route.salesPaused
    || route.hiddenFromPublic || route.stationIds.length < 2) {
    return 'CLOSED';
  }
  const stops = route.stationIds.map(id => stations.find(station => station.id === id));
  if (stops.some(stop => !stop?.enabled || stop.salesPaused)) {
    return 'CLOSED';
  }
  if (routePublicSalesEnabled(route, env)
    && !testMarker.test(route.name) && stops.every(stop => !testMarker.test(stop!.name))) {
    return 'PUBLIC';
  }
  return testOwners(env).length ? 'TEST_ONLY' : 'CLOSED';
}

export function mayCreateBusOrder(owner: string, route: Route | undefined, stations: Station[],
  env: Environment = process.env) {
  const access = routeBookingAccess(route, stations, env);
  return access === 'PUBLIC' || (access === 'TEST_ONLY' && testOwners(env).includes(owner));
}
