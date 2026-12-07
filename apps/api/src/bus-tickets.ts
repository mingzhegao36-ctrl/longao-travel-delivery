import { ConflictException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { BusOrder } from './bus-orders.service.js';

export interface BusTicket {
  id: string; orderId: string; passengerId: string; name: string;
  ticketType: string; unitFareFen: number; companionId: string | null;
  tripId: string; fromId: string; toId: string; issuedAt: string;
  correctionVersion?:number; eligibleCompanion?:boolean;
}

export function eligibleCompanion(order:BusOrder,ticket:BusTicket) {
  return ticket.eligibleCompanion ?? order.pricing?.tickets.find(l=>l.passengerId===ticket.passengerId)?.eligibleCompanion ?? false;
}

// Caller holds the same transaction as the receipt and sold inventory update.
export function canDisplayTickets(db: DatabaseSync, order: BusOrder) {
  if (order.status !== 'PAID' || order.paymentStatus !== 'PAID' || order.inventoryStatus !== 'SOLD' || order.paymentMode !== 'LOCAL_SIMULATION') return false;
  const receipt = db.prepare('SELECT amount_fen,mode FROM payment_receipts WHERE order_id=? AND payment_id=?').get(order.id, order.paymentId || '');
  const rows = db.prepare('SELECT from_id,to_id,seats,state FROM bus_reservations WHERE order_id=?').all(order.id);
  return !!receipt && receipt.mode === 'LOCAL_SIMULATION' && receipt.amount_fen === order.amountDueFen
    && !!order.reservation && rows.length === order.reservation.segments.length
    && order.reservation.segments.every(s => rows.some(r => r.from_id === s.fromId && r.to_id === s.toId && r.state === 'SOLD' && r.seats === order.passengers.length));
}

export function issueTickets(db: DatabaseSync, order: BusOrder) {
  if (!db.isTransaction) throw new Error('出票必须处于付款确认事务中');
  if (!canDisplayTickets(db, order)) throw new ConflictException('收款与座位尚未核对，不可出票');
  const lines = order.pricing?.tickets;
  if (!lines || lines.length !== order.passengers.length || new Set(lines.map(t => t.passengerId)).size !== lines.length
    || lines.reduce((sum, t) => sum + t.unitFareFen, 0) !== order.amountDueFen
    || lines.some(t => !order.passengers.some(p => 'id' in p && p.id === t.passengerId))) throw new ConflictException('乘客计价快照不完整，请人工核对');
  for (const line of lines) {
    if (db.prepare('SELECT id FROM bus_tickets WHERE order_id=? AND passenger_id=?').get(order.id, line.passengerId)) continue;
    const ticket: BusTicket = { id: randomUUID(), orderId: order.id, passengerId: line.passengerId, name: line.name,
      ticketType: line.ticketType, unitFareFen: line.unitFareFen, companionId: line.companionId,
      tripId: order.selection.tripId, fromId: order.selection.from.id, toId: order.selection.to.id, issuedAt: new Date().toISOString() };
    // Opaque 256-bit token: no passenger information, phone, certificate or order ID.
    db.prepare('INSERT INTO bus_tickets(id,order_id,passenger_id,token,body) VALUES(?,?,?,?,?)')
      .run(ticket.id, order.id, line.passengerId, randomBytes(32).toString('hex'), JSON.stringify(ticket));
    db.prepare('INSERT INTO bus_order_events(order_id,actor_id,action,created_at) VALUES(?,?,?,?)')
      .run(order.id, 'ticket-system', 'LOCAL_TICKET_ISSUED', ticket.issuedAt);
  }
}
