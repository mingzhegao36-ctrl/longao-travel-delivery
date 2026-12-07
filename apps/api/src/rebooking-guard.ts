import {ConflictException} from '@nestjs/common';
import type {DatabaseSync} from 'node:sqlite';
import {canDisplayTickets} from './bus-tickets.js';
import {requireRunningTrip} from './trip-suspension.js';
export function requireRebookingTarget(db:DatabaseSync,refundId:string){
 if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='bus_rebookings'").get())return;
 const r=db.prepare('SELECT target_order_id FROM bus_rebookings WHERE refund_id=?').get(refundId);if(!r)return;
 const row=db.prepare('SELECT body FROM bus_orders WHERE id=?').get(r.target_order_id),o=row?JSON.parse(String(row.body)):null;
 if(!o||!canDisplayTickets(db,o)||db.prepare('SELECT 1 FROM bus_ticket_releases WHERE order_id=?').get(o.id)||db.prepare('SELECT 1 FROM ticket_restrictions WHERE ticket_id IN (SELECT id FROM bus_tickets WHERE order_id=?)').get(o.id))throw new ConflictException('改签新票尚未确认有效付款，原票退款不能批准或执行');
 requireRunningTrip(db,o.selection.tripId);
}
