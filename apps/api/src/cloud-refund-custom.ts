import { BadRequestException, ConflictException } from '@nestjs/common';
import { record } from './cloud-money-validation.js';
import type { RefundLine } from './cloud-ticket-types.js';

const rangeMessage = '自定义退款金额须在 ¥0.01 至所选票实付总额之间';

export function ticketRefundableFen(ticket: { unitFareFen: number; careRefundedFen?: number }) {
  const { unitFareFen } = ticket;
  const careRefundedFen = ticket.careRefundedFen ?? 0;
  if (!Number.isSafeInteger(unitFareFen) || !Number.isSafeInteger(careRefundedFen)
    || careRefundedFen < 0 || unitFareFen < careRefundedFen) {
    throw new ConflictException('原票可退余额异常');
  }
  return unitFareFen - careRefundedFen;
}

export function refundCustomAmountFen(input: unknown, required: boolean): number | undefined {
  const data = record(input);
  if (!required) {
    if (Object.hasOwn(data, 'customAmountFen')) throw new BadRequestException('仅自定义金额退款可填写核准金额');
    return undefined;
  }
  const value = data.customAmountFen;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new BadRequestException(rangeMessage);
  }
  return value;
}

export function allocateCustomRefundLines(lines: RefundLine[], customAmountFen: number | undefined): RefundLine[] {
  if (lines.some(line => !Number.isSafeInteger(line.paidFen) || line.paidFen < 0)) {
    throw new ConflictException('原票实付金额无效');
  }
  const total = lines.reduce((sum, line) => sum + line.paidFen, 0);
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(customAmountFen)
    || customAmountFen === undefined || customAmountFen < 1 || customAmountFen > total) {
    throw new BadRequestException(rangeMessage);
  }
  const denominator = BigInt(total);
  const shares = lines.map(({ ticketId, paidFen }, index) => {
    const product = BigInt(paidFen) * BigInt(customAmountFen);
    return { index, ticketId, fen: Number(product / denominator), remainder: product % denominator };
  });
  const remaining = customAmountFen - shares.reduce((sum, share) => sum + share.fen, 0);
  // A ticket ID breaks equal remainders independently of the incoming line order.
  const ranked = [...shares].sort((a, b) => {
    if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1;
    return a.ticketId.localeCompare(b.ticketId);
  });
  for (const share of ranked.slice(0, remaining)) shares[share.index].fen++;
  return lines.map((line, index) => {
    const refundFen = shares[index].fen;
    const feeFen = line.paidFen - refundFen;
    const rate = line.paidFen ? Math.round(feeFen * 100 / line.paidFen) : 0;
    return { ...line, refundFen, feeFen, rate };
  });
}
