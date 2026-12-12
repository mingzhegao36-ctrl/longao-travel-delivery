import { ConflictException } from '@nestjs/common';
import { attemptNumber } from './cloud-refund-attempts.js';
import type { CloudRefund } from './cloud-ticket-types.js';
import type { ChannelRefund } from './wechat-order-refunds.js';

export function feeReturnView(source: CloudRefund, related: CloudRefund[]) {
  const children = related.filter(r => r.sourceRefundId === source.id);
  const lines = source.kind || source.state !== 'SUCCEEDED' ? [] : source.lines.filter(line => {
    if (!Number.isSafeInteger(line.feeFen) || line.feeFen <= 0 || line.feeFen !== line.paidFen - line.refundFen) return false;
    return !related.some(r => r.id !== source.id && !['WITHDRAWN', 'REJECTED'].includes(r.state)
      && !(r.kind === 'JOURNEY_CARE' && r.state === 'SUCCEEDED') && r.lines.some(l => l.ticketId === line.ticketId));
  });
  return { lines, children: children.map(r => ({ id: r.id, amountFen: r.amountFen, state: r.state })) };
}

// Validate every live channel record against this order, including console-issued refunds.
// An unmatched SUCCESS may only be recorded with the operator's exact receipt reference.
export function reconcileFeeLedger(rows: ChannelRefund[], related: CloudRefund[], child: CloudRefund, external?: string) {
  const used = new Set<string>();
  for (const r of related) {
    if (!r.amountFen) continue;
    if (r.state !== 'SUCCEEDED') {
      if (r.id !== child.id && ['REVIEW', 'PROCESSING'].includes(r.state)) {
        throw new ConflictException('订单有其他退款结果待核对');
      }
      continue;
    }
    const found = rows.find(row => row.number === attemptNumber(r) && row.state === 'SUCCESS'
      && row.fen === r.amountFen && (!r.refundId || row.id === r.refundId));
    if (!found || used.has(found.id)) throw new ConflictException('原退款与微信记录不一致，请先核对');
    used.add(found.id);
  }
  const remaining = rows.filter(row => !used.has(row.id) && row.state !== 'REFUNDCLOSE');
  if (!external && !remaining.length) return;
  const [row] = remaining;
  if (external && remaining.length === 1 && row.state === 'SUCCESS' && row.fen === child.amountFen
    && (row.id === external || row.number === external) && !related.some(r => attemptNumber(r) === row.number)) return row;
  throw new ConflictException('微信有未核对的退款记录，请核实对应乘客和退款单号后登记已退金额');
}
