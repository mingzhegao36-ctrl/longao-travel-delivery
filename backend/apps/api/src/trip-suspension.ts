import { ConflictException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';

export function tripSuspended(db:DatabaseSync,tripId:string) {
  return !!db.prepare('SELECT 1 FROM trip_suspensions WHERE trip_id=?').get(tripId);
}
export function requireRunningTrip(db:DatabaseSync,tripId:string) {
  if(tripSuspended(db,tripId))throw new ConflictException('班次已停运，请查看停运处理进度');
}
export function suspensionOwnsTicket(db:DatabaseSync,ticketId:string) {
  return !!db.prepare(`SELECT 1 FROM bus_tickets t JOIN bus_orders o ON o.id=t.order_id
    JOIN trip_suspensions s ON s.trip_id=json_extract(o.body,'$.selection.tripId')
    WHERE t.id=? AND NOT EXISTS(SELECT 1 FROM suspension_exclusions e WHERE e.ticket_id=t.id)`).get(ticketId);
}
