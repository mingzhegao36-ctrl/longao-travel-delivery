import { ConflictException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';

export interface SegmentInventory { fromId: string; toId: string; capacity: number; occupied: number; remaining: number }

export function loadsMatchStops(stops: string[], loads?: Map<string, number>) {
  if (!loads?.size) return true;
  const pairs = new Set(stops.slice(1).map((to, index) => stops[index] + ':' + to));
  for (const [pair, seats] of loads) {
    if (seats !== 0 && !pairs.has(pair)) return false;
  }
  return true;
}

// A deadline alone is NOT evidence that payment failed or a payment order closed.
// HELD rows continue to consume capacity until a trusted close flow releases them.
export function segmentInventory(db: DatabaseSync, tripId: string, stationIds: string[], capacity: number): SegmentInventory[] {
  const rows = db.prepare(`
    SELECT from_id,to_id,SUM(seats - (SELECT COUNT(*) FROM bus_ticket_releases rel
      WHERE rel.order_id = held.order_id)) AS occupied
    FROM bus_reservations held WHERE trip_id = ? AND state IN ('HELD','SOLD')
    GROUP BY from_id,to_id
  `).all(tripId);
  const loads = new Map(rows.map(row => [row.from_id + ':' + row.to_id, Number(row.occupied)]));
  if (!loadsMatchStops(stationIds, loads)) throw new ConflictException('历史占座与班次站序不一致，请核对库存');
  return stationIds.slice(0, -1).map((fromId, index) => {
    const toId = stationIds[index + 1];
    const occupied = loads.get(fromId + ':' + toId) ?? 0;
    if (!Number.isSafeInteger(occupied) || occupied < 0) throw new ConflictException('库存数量异常');
    return { fromId, toId, capacity, occupied, remaining: Math.max(0, capacity - occupied) };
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
