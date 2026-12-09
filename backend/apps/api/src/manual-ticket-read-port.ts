import type { SqlExecutor } from './database.service.js';
import type { CloudTicketStore } from './cloud-ticket-store.js';
import type { CloudTicket } from './cloud-ticket-types.js';

export async function manualTicketCounts(
  tx: SqlExecutor, appid: string, trips: {id: string; stops: {stationId: string}[]}[], store: CloudTicketStore,
) {
  const counts = new Map<string, number>();
  const stations = new Map(trips.map(t => [t.id, new Set(t.stops.map(s => s.stationId))]));
  for (let offset = 0; offset < trips.length; offset += 50) {
    const ids = trips.slice(offset, offset + 50).map(t => t.id);
    const slots = ids.map((_, i) => '$' + (i + 2)).join(',');
    const rows = await tx.query<{trip_id: string; id: string; order_id: string; body: string}>(
      `SELECT o.trip_id,t.id,t.body,t.order_id FROM cloud_bus_tickets t
       JOIN cloud_bus_orders o ON o.appid=t.appid AND o.id=t.order_id
       WHERE t.appid=$1 AND o.trip_id IN (${slots}) AND t.state='ISSUED' AND o.state='PAID'
       AND EXISTS (SELECT 1 FROM cloud_bus_events e WHERE e.appid=o.appid AND e.order_id=o.id
                   AND e.action='MANUAL_ID_REQUIRED')`,
      [appid, ...ids],
    );
    const boarding = new Map<string, string>();
    for (const row of rows.rows) {
      if (!store.open<CloudTicket>('ticket', appid, row.id, row.body).manualIdentityRequired) continue;
      let station = boarding.get(row.order_id);
      if (!station) {
        const order = await store.loadOrder(tx, appid, row.order_id);
        if (order.suspension) continue;
        station = order.selection.from.id;
        boarding.set(row.order_id, station);
      }
      if (stations.get(row.trip_id)?.has(station)) {
        counts.set(row.trip_id, (counts.get(row.trip_id) ?? 0) + 1);
      }
    }
  }
  return counts;
}
