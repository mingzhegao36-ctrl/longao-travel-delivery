import { ConflictException } from '@nestjs/common';

export type RefundChannel = 'PASSENGER' | 'WEB_STAFF';

// Use the boarding time frozen in the original order, even after a timetable change.
export function refundRate(
  boardingDepartureAt: string,
  now: number,
  _channel: RefundChannel = 'PASSENGER',
): 0 {
  const delta = Date.parse(boardingDepartureAt) - now;
  if (!Number.isFinite(delta)) throw new ConflictException('上车站发车时刻无效');
  if (delta <= 0) throw new ConflictException('上车站已发车，不再受理退票');
  return 0;
}

export function refundCost(paidFen: number, rate: number): { feeFen: number; refundFen: number } {
  // Retain 20% for stored historical refunds and their settlement evidence.
  if (!Number.isSafeInteger(paidFen) || paidFen < 0 || ![0, 10, 20, 50].includes(rate)) {
    throw new ConflictException('原票款或退票费率无效');
  }
  const feeFen = Number((BigInt(paidFen) * BigInt(rate) + 50n) / 100n);
  return { feeFen, refundFen: paidFen - feeFen };
}
