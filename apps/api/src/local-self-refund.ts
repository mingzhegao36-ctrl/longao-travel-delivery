import { ConflictException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import type { BusRefund } from './bus-refunds.service.js';
import type { BusOrder } from './bus-orders.service.js';
import { canDisplayTickets } from './bus-tickets.js';
import { requireRebookingTarget } from './rebooking-guard.js';
import { refundCost, refundRate } from './refund-policy.js';
import { requireRunningTrip } from './trip-suspension.js';

export function checkSelfRefund(db: DatabaseSync, r: BusRefund, order: BusOrder) {
  requireRunningTrip(db, order.selection.tripId);
  requireRebookingTarget(db, r.id);
  if (order.amountDueFen === null || !canDisplayTickets(db, order) || order.paymentId !== r.intent.paymentId) {
    throw new ConflictException('原收款或订单待核对');
  }
  const payment = db.prepare(
    'SELECT transaction_id,amount_fen FROM payment_receipts WHERE order_id=? AND payment_id=?',
  ).get(r.orderId, r.intent.paymentId);
  const prior = db.prepare(
    'SELECT COALESCE(SUM(amount_fen),0) AS total FROM refund_receipts WHERE payment_id=?',
  ).get(r.intent.paymentId);
  if (!payment || payment.transaction_id !== r.intent.paymentTransactionId || payment.amount_fen !== order.amountDueFen
    || r.amountFen + Number(prior?.total) > order.amountDueFen) throw new ConflictException('可退余额待核对');
  const concurrent = db.prepare(
    `SELECT 1 FROM bus_refunds WHERE order_id=? AND id<>?
     AND json_extract(body,'$.state') IN ('COORDINATION','PENDING','APPROVED','PROCESSING','REVIEW') LIMIT 1`,
  ).get(r.orderId, r.id);
  const adjustment = db.prepare(
    `SELECT 1 FROM bus_tickets t WHERE t.order_id=? AND
      (EXISTS (SELECT 1 FROM ticket_funding f WHERE f.ticket_id=t.id)
       OR EXISTS (SELECT 1 FROM ticket_restrictions h WHERE h.ticket_id=t.id
         AND h.kind NOT IN ('REFUNDED','REFUND_PENDING'))) LIMIT 1`,
  ).get(r.orderId);
  const incident = db.prepare(
    `SELECT 1 FROM trip_incidents i, json_each(i.body,'$.orderIds') o
     WHERE json_extract(i.body,'$.tripId')=? AND o.value=? LIMIT 1`,
  ).get(order.selection.tripId, r.orderId);
  if (incident || concurrent || adjustment) throw new ConflictException('订单存在其他售后');
  if (!r.lines.length || r.lines.reduce((sum, line) => sum + line.refundFen, 0) !== r.amountFen
    || r.lines.some(line => {
      const cost = refundCost(line.paidFen, line.rate);
      return line.rate !== refundRate(order.selection.originDepartureAt, Date.parse(line.appliedAt), 'PASSENGER')
        || line.refundFen !== cost.refundFen || line.feeFen !== cost.feeFen;
    })) throw new ConflictException('原票款明细待核对');
}
