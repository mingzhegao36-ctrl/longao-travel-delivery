import { ConflictException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import type { Trip } from './catalog.service.js';

import { careTerminal, refundTerminal } from './cloud-ticketing-read-port.js';

export { assertNoUnsettledOrdersForTrips as guardCloudOrders } from './cloud-ticketing-read-port.js';

export function guardLocalOrders(db: DatabaseSync, affected: Trip[], live: Trip[]) {
  const active = new Set(live.map(t => t.id));
  const hasCare = affected.length && db.prepare("SELECT 1 FROM pragma_table_list WHERE name='bus_care'").get();
  for (const trip of affected) {
    const dispatch = db.prepare('SELECT 1 FROM dispatch_plans WHERE trip_id=? AND julianday(end_at)>=julianday(\'now\')')
      .get(trip.id);
    if (dispatch) throw new ConflictException('站点关联未结束的调度安排');
    const order = db.prepare("SELECT 1 FROM bus_orders WHERE json_extract(body,'$.selection.tripId')=? " +
      "AND json_extract(body,'$.status') IN ('SUBMITTED','REVIEW') LIMIT 1").get(trip.id);
    if (order) throw new ConflictException('站点关联未结束订单，请先核对订单');
    const held = db.prepare("SELECT 1 FROM bus_reservations WHERE trip_id=? AND state='HELD' LIMIT 1").get(trip.id);
    if (held) throw new ConflictException('站点仍有活跃占座');
    const orders = " FROM bus_orders o WHERE json_extract(o.body,'$.selection.tripId')=? ";
    for (const table of (hasCare ? ['bus_refunds', 'bus_care'] : ['bus_refunds'])) {
      const terminal = table === 'bus_refunds' ? refundTerminal : careTerminal;
      const open = db.prepare('SELECT 1' + orders + 'AND EXISTS (SELECT 1 FROM ' + table +
        " r WHERE r.order_id=o.id AND json_extract(r.body,'$.state') NOT IN (" + terminal + ')) LIMIT 1').get(trip.id);
      if (open) throw new ConflictException('站点关联未完结退票或售后');
    }
    const unfinished = db.prepare('SELECT 1' + orders + "AND json_extract(o.body,'$.status')='PAID' AND " +
      '(NOT EXISTS (SELECT 1 FROM bus_tickets t WHERE t.order_id=o.id) OR EXISTS ' +
      '(SELECT 1 FROM bus_tickets t LEFT JOIN bus_checkins c ON c.ticket_id=t.id ' +
      'LEFT JOIN bus_ticket_releases r ON r.ticket_id=t.id WHERE t.order_id=o.id ' +
      'AND c.ticket_id IS NULL AND r.ticket_id IS NULL)) LIMIT 1').get(trip.id);
    if (unfinished) throw new ConflictException('站点关联尚未履约或关闭的票券');
    if (active.has(trip.id)) {
      const valid = db.prepare('SELECT 1 FROM bus_tickets t JOIN bus_orders o ON o.id=t.order_id ' +
        'LEFT JOIN bus_ticket_releases r ON r.ticket_id=t.id ' +
        "WHERE json_extract(o.body,'$.selection.tripId')=? AND r.ticket_id IS NULL LIMIT 1").get(trip.id);
      if (valid) throw new ConflictException('站点仍有有效票券');
      const sold = db.prepare("SELECT 1 FROM bus_reservations WHERE trip_id=? AND state='SOLD' " +
        'AND seats>(SELECT COUNT(*) FROM bus_ticket_releases r WHERE r.order_id=bus_reservations.order_id) LIMIT 1').get(trip.id);
      if (sold) throw new ConflictException('站点仍有已售座位');
    }
  }
}
