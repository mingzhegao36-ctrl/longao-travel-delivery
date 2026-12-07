import { ConflictException } from '@nestjs/common';
import { tradeNumber, type CloudTicketStore } from './cloud-ticket-store.js';
import type { CloudRefund, MoneyContext } from './cloud-ticket-types.js';

// The caller holds the order write lock when applying or reviewing a refund.
// Reserve other live claims as well as money already returned.
export async function requireRefundBudget(
  store: CloudTicketStore, ctx: MoneyContext, amountFen: number, excludeId = '',
) {
  const payment = await store.payment(ctx);
  if (ctx.order.status !== 'PAID' || payment?.state !== 'PAID'
    || typeof payment.transactionId !== 'string' || !payment.transactionId.trim()
    || payment.orderId !== ctx.order.id || payment.tradeNo !== tradeNumber(ctx.order.id)
    || !Number.isSafeInteger(payment.amountFen) || payment.amountFen !== ctx.order.amountDueFen
    || !Number.isSafeInteger(amountFen) || amountFen < 0) {
    throw new ConflictException('原收款或退款金额不一致');
  }
  const rows = (await ctx.tx.query<{ id: string; body: string }>(
    `SELECT id,body FROM cloud_bus_refunds WHERE appid=$1 AND order_id=$2 AND id<>$3
     AND state IN ('PENDING','COORDINATION','APPROVED','PROCESSING','REVIEW','SUCCEEDED')`,
    [ctx.appid, ctx.order.id, excludeId],
  )).rows;
  let committedFen = 0;
  let succeededFen = 0;
  for (const row of rows) {
    const refund = store.open<CloudRefund>('refund', ctx.appid, row.id, row.body);
    if (!Number.isSafeInteger(refund.amountFen) || refund.amountFen < 0) {
      throw new ConflictException('已有退款金额待核对');
    }
    if (refund.state === 'SUCCEEDED') succeededFen += refund.amountFen;
    else committedFen += refund.amountFen;
  }
  const refundedFen = ctx.order.refundedFen ?? 0;
  if (!Number.isSafeInteger(refundedFen) || refundedFen < 0
    || amountFen + committedFen + Math.max(refundedFen, succeededFen) > payment.amountFen) {
    throw new ConflictException('退款超过原订单剩余可退实付总额');
  }
  return payment;
}
