import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CloudTicketStore, digest, tradeNumber } from './cloud-ticket-store.js';
import type { CloudRefund, MoneyContext, Payment } from './cloud-ticket-types.js';

function receiptMatches(ctx: MoneyContext, p: Payment) {
  const o = ctx.order;
  return p.appId === ctx.appid && p.orderId === o.id && p.tradeNo === tradeNumber(o.id)
    && p.state === 'REVIEW' && !!p.transactionId && !!p.paidAt && p.amountFen === o.amountDueFen
    && Number.isSafeInteger(p.amountFen) && p.amountFen > 0
    && o.status === 'REVIEW' && o.paymentStatus === 'PAID' && !o.refundedFen && !o.refundedSeats
    && (o.inventoryStatus === 'HELD' || o.inventoryStatus === 'RELEASED')
    && (p.reviewReason === 'LATE_PAYMENT' || p.reviewReason === 'PAID_AFTER_CLOSE')
    && p.reviewReason === o.paymentReview;
}

function receiptHash(p: Payment) {
  return digest(['UNTICKETED_PAYMENT', p.orderId, p.tradeNo, p.transactionId, p.amountFen]);
}

export async function registerUnticketedRefund(store: CloudTicketStore, ctx: MoneyContext, p: Payment) {
  if (p.unticketedRefundId) return store.refund(ctx, p.unticketedRefundId);
  if (!receiptMatches(ctx, p) || (await store.tickets(ctx)).length) {
    throw new ConflictException('原单收款或票券不符合无票退款条件');
  }
  const r: CloudRefund = {
    kind: 'UNTICKETED_PAYMENT',
    id: randomUUID(),
    orderId: p.orderId,
    ownerId: ctx.order.ownerId,
    requestKey: randomUUID(),
    payloadHash: receiptHash(p),
    state: 'PENDING',
    version: 1,
    lines: [],
    amountFen: p.amountFen,
    feeFen: 0,
    reason: '已确认收款未出票，全额原路退款',
    createdAt: new Date().toISOString(),
    mode: 'WECHAT_PAY',
  };
  p.unticketedRefundId = r.id;
  await store.saveRefund(ctx, r);
  await store.savePayment(ctx, p);
  await store.event(ctx, 'system', 'UNTICKETED_REFUND_REGISTERED');
  return r;
}

export async function validateUnticketedRefund(
  store: CloudTicketStore, ctx: MoneyContext, r: CloudRefund, p: Payment,
) {
  if (!receiptMatches(ctx, p) || r.kind !== 'UNTICKETED_PAYMENT' || r.id !== p.unticketedRefundId
    || r.orderId !== p.orderId || r.ownerId !== ctx.order.ownerId || r.payloadHash !== receiptHash(p)
    || r.amountFen !== p.amountFen || r.feeFen !== 0 || r.lines.length || (await store.tickets(ctx)).length) {
    throw new ConflictException('无票退款金额或原收款凭证不一致');
  }
  if (ctx.order.inventoryStatus === 'HELD') {
    await store.reservations(ctx, 'HELD', ctx.order.reservation.seats);
  } else {
    const rows = (await ctx.tx.query<{ from_id: string; to_id: string; state: string }>(
      'SELECT from_id,to_id,state FROM cloud_bus_reservations WHERE appid=$1 AND order_id=$2',
      [ctx.appid, r.orderId],
    )).rows;
    const segments = ctx.order.reservation.segments;
    if (rows.length !== segments.length || segments.some(segment => !rows.some(row =>
      row.from_id === segment.fromId && row.to_id === segment.toId && row.state === 'RELEASED'))) {
      throw new ConflictException('原单释放记录不一致');
    }
  }
}

export async function settleUnticketedRefund(
  store: CloudTicketStore, ctx: MoneyContext, r: CloudRefund, p: Payment,
) {
  await validateUnticketedRefund(store, ctx, r, p);
  const o = ctx.order;
  if (o.inventoryStatus === 'HELD') {
    await ctx.tx.query(
      "UPDATE cloud_bus_reservations SET state='RELEASED' WHERE appid=$1 AND order_id=$2 AND state='HELD'",
      [ctx.appid, o.id],
    );
  }
  o.refundedFen = r.amountFen;
  o.inventoryStatus = 'RELEASED';
  o.paymentStatus = 'REFUNDED';
  o.status = 'CANCELLED';
  delete o.paymentReview;
  delete p.reviewReason;
  p.state = 'PAID';
  await store.savePayment(ctx, p);
  await store.event(ctx, r.executedBy!, 'UNTICKETED_PAYMENT_REFUNDED');
}
