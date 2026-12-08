import { ServiceUnavailableException } from '@nestjs/common';
import type { SqlExecutor } from './database.service.js';
import { travellerKeyConfigured } from './traveller-crypto.js';
import { bookingAccessConfigured, routeBookingAccess, type BookingAccess } from './bus-booking-access.js';
import type { Route, Station } from './catalog.service.js';

export const cloudBusSchema = [
  `CREATE TABLE IF NOT EXISTS cloud_bus_orders (appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, owner_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, trip_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, request_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, state VARCHAR(16) NOT NULL, deadline_ms BIGINT NOT NULL, created_ms BIGINT NOT NULL, body MEDIUMTEXT NOT NULL, PRIMARY KEY(appid,id), UNIQUE KEY bus_request(appid,owner_id,request_key), INDEX bus_owner(appid,owner_id,created_ms,id), INDEX bus_expiry(appid,state,deadline_ms), INDEX bus_trip(appid,trip_id,state)) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_bus_reservations (appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, order_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, trip_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, from_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, to_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, seats INT UNSIGNED NOT NULL, state VARCHAR(16) NOT NULL, PRIMARY KEY(appid,order_id,from_id,to_id), INDEX bus_segment(appid,trip_id,state)) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_bus_events (seq BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, order_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, actor_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, action VARCHAR(40) NOT NULL, created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), INDEX bus_event(appid,order_id,seq)) ENGINE=InnoDB`,
];
export function cloudBusConfigured() { return process.env.BUS_ORDER_STORE === 'mysql' && process.env.CATALOG_STORE === 'mysql' && process.env.TRAVELLER_STORE === 'mysql' && travellerKeyConfigured(); }
export function cloudBookingEnabled() { return cloudBusConfigured() && bookingAccessConfigured(); }
export function cloudRouteBookingAccess(route: Route | undefined, stations: Station[]): BookingAccess {
  return cloudBusConfigured() ? routeBookingAccess(route, stations) : 'CLOSED';
}
export async function cloudSegments(tx: SqlExecutor, appid: string, tripId: string, stationIds: string[], capacity: number) {
  const used = await readTripOccupancy(tx, appid, [tripId]);
  const occupied = used.get(tripId) ?? 0;
  return stationIds.slice(0, -1).map((fromId, index) => ({
    fromId, toId: stationIds[index + 1], capacity, occupied, remaining: Math.max(0, capacity - occupied),
  }));
}

export async function readTripOccupancy(tx: SqlExecutor, appid: string, tripIds: string[]) {
  const slots = tripIds.map((_, index) => '$' + (index + 2)).join(',');
  const result = new Map<string, number>();
  if (!slots) return result;
  const { rows } = await tx.query<{ trip_id: string; used: number }>(
    `SELECT trip_id,SUM(seats) AS used FROM (
      SELECT trip_id,order_id,MAX(seats) AS seats FROM cloud_bus_reservations
      WHERE appid=$1 AND trip_id IN (${slots}) AND state IN ('HELD','SOLD')
      GROUP BY trip_id,order_id
    ) reservations GROUP BY trip_id`, [appid, ...tripIds],
  );
  for (const row of rows) {
    const used = Number(row.used);
    if (!Number.isSafeInteger(used) || used < 0) throw new ServiceUnavailableException('库存数量异常');
    result.set(row.trip_id, used);
  }
  return result;
}
