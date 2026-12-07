import { NotFoundException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import type { BusOrder } from './bus-orders.service.js';
import type { PaymentIntent } from './payment-gateway.js';

export interface Attempt extends PaymentIntent {
  state: 'PENDING' | 'UNPAID' | 'PAID' | 'CLOSED' | 'REVIEW';
  closeReason?: 'CANCEL' | 'EXPIRE';
  checks: number;
  lastError?: string;
}

// Use the caller's transaction handle; these helpers never open or commit a transaction.
export function readOrder(db: DatabaseSync, id: string, owner?: string): BusOrder {
  const row = owner
    ? db.prepare('SELECT body FROM bus_orders WHERE id=? AND owner_id=?').get(id, owner)
    : db.prepare('SELECT body FROM bus_orders WHERE id=?').get(id);
  if (!row) {
    throw new NotFoundException('订单不存在或无权操作');
  }
  return JSON.parse(String(row.body));
}

export function readAttempt(db: DatabaseSync, orderId: string): Attempt | undefined {
  const row = db.prepare('SELECT body FROM payment_attempts WHERE order_id=?').get(orderId);
  return row ? JSON.parse(String(row.body)) : undefined;
}

export function storeAttempt(db: DatabaseSync, a: Attempt, delay = 5000) {
  db.prepare('INSERT INTO payment_attempts VALUES(?,?,?,?) ON CONFLICT(order_id)'
    + ' DO UPDATE SET body=excluded.body,next_check_at=excluded.next_check_at')
    .run(a.orderId, a.id, JSON.stringify(a), Date.now() + delay);
}

export function storeOrder(db: DatabaseSync, order: BusOrder, action: string, actor = 'payment-system') {
  db.prepare('UPDATE bus_orders SET body=? WHERE id=?').run(JSON.stringify(order), order.id);
  db.prepare('INSERT INTO bus_order_events(order_id,actor_id,action,created_at) VALUES(?,?,?,?)')
    .run(order.id, actor, action, new Date().toISOString());
}
