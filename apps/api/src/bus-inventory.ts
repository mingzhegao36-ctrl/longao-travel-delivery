import { ConflictException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';

export interface SegmentInventory { fromId: string; toId: string; capacity: number; occupied: number; remaining: number }

// A deadline alone is NOT evidence that payment failed or a payment order closed.
// HELD rows continue to consume capacity until a trusted close flow releases them.
export function segmentInventory(db: DatabaseSync, tripId: string, stationIds: string[], capacity: number): SegmentInventory[] {
  const occupied = db.prepare(`SELECT from_id, to_id, SUM(seats - (SELECT COUNT(*) FROM bus_ticket_releases rel WHERE rel.order_id=bus_reservations.order_id)) AS seats FROM bus_reservations
    WHERE trip_id = ? AND state IN ('HELD', 'SOLD') GROUP BY from_id, to_id`).all(tripId);
  return stationIds.slice(0, -1).map((fromId, index) => {
    const toId = stationIds[index + 1];
    const count = Number(occupied.find(r => r.from_id === fromId && r.to_id === toId)?.seats || 0);
    return { fromId, toId, capacity, occupied: count, remaining: Math.max(0, capacity - count) };
  });
}

// Called within the SAME BEGIN IMMEDIATE transaction as order/pricing/event writes.
export function reserveSegments(db: DatabaseSync, orderId: string, tripId: string, segments: SegmentInventory[], seats: number, deadline: string, now: string) {
  if (!segments.length || !Number.isSafeInteger(seats) || seats < 1 || Date.parse(deadline) <= Date.parse(now)) throw new ConflictException('班次已停售，请重新查询');
  if (segments.some(s => s.remaining < seats)) throw new ConflictException('所选区间余票不足，请减少乘客或重新查询班次');
  const insert = db.prepare(`INSERT INTO bus_reservations(order_id,trip_id,from_id,to_id,seats,state,payment_deadline,created_at)
    VALUES(?,?,?,?,?,'HELD',?,?)`);
  for (const segment of segments) insert.run(orderId, tripId, segment.fromId, segment.toId, seats, deadline, now);
  return { seats, segments: segments.map(({ fromId, toId }) => ({ fromId, toId })), paymentDeadline: deadline };
}
