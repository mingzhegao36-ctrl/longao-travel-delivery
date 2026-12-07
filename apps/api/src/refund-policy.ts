import { ConflictException } from '@nestjs/common';

export type RefundChannel = 'PASSENGER' | 'WEB_STAFF';

// The channel is chosen by the authenticated service, never by request data.
export function refundRate(
  originDepartureAt: string,
  now: number,
  channel: RefundChannel = 'PASSENGER',
): 0 | 10 | 50 {
  const delta = Date.parse(originDepartureAt) - now;
  if (!Number.isFinite(delta)) throw new ConflictException('始发时刻无效');
  if (delta <= 0) throw new ConflictException('车辆已发车，不再受理退票');
  if (delta < 15 * 60000 && channel !== 'WEB_STAFF') {
    throw new ConflictException('始发站发车前15分钟内不再受理线上退票，请前往中央大街集散中心窗口办理');
  }
  return delta >= 7 * 24 * 3600000 ? 0 : delta >= 24 * 3600000 ? 10 : 50;
}

export function refundCost(paidFen: number, rate: number): { feeFen: number; refundFen: number } {
  // Retain 20% for stored historical refunds and their settlement evidence.
  if (!Number.isSafeInteger(paidFen) || paidFen < 0 || ![0, 10, 20, 50].includes(rate)) {
    throw new ConflictException('原票款或退票费率无效');
  }
  const feeFen = Number((BigInt(paidFen) * BigInt(rate) + 50n) / 100n);
  return { feeFen, refundFen: paidFen - feeFen };
}
