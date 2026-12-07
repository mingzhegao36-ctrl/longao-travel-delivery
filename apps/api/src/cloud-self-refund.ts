import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { requireRebookingTarget } from './cloud-aftersales-claims.js';
import { acceptsPayment, coordinated, verifyClaims } from './cloud-refund-claims.js';
import { tradeNumber, type CloudTicketStore } from './cloud-ticket-store.js';
import type { CloudRefund, MoneyContext } from './cloud-ticket-types.js';
import type { CloudWechatGateway } from './cloud-wechat-gateway.js';
import { refundCost, refundRate } from './refund-policy.js';
import { selfRefundActor, selfRefundEnabled, selfRefundPolicy } from './self-refund-policy.js';

export async function checkedPayment(store: CloudTicketStore, gateway: CloudWechatGateway, ctx: MoneyContext, r: CloudRefund) {
  const payment = await store.payment(ctx);
  if (!acceptsPayment(r, payment) || payment.orderId !== r.orderId || payment.tradeNo !== tradeNumber(r.orderId)
    || payment.amountFen !== ctx.order.amountDueFen || r.amountFen > payment.amountFen - (ctx.order.refundedFen || 0)) {
    throw new ConflictException('原收款或可退余额不一致');
  }
  gateway.assertAccount(payment);
  await requireRebookingTarget(store, ctx, r);
  await verifyClaims(store, ctx, r, payment);
  return payment;
}

// Run inside the original order lock. Only the caller that commits this transition may submit.
export async function prepareSelfRefund(store: CloudTicketStore, gateway: CloudWechatGateway, ctx: MoneyContext, id: string) {
  const r = await store.refund(ctx, id);
  if (!r.selfService || r.state !== 'PENDING' || r.requestedBy || r.reviewedBy || r.executedBy
    || (r.kind && r.kind !== 'REBOOKING') || !selfRefundEnabled()) return;
  let totalFen: number;
  let notifyUrl: string;
  try {
    if (r.kind === 'REBOOKING' && r.rebookingTargetId) {
      const target = await store.loadOrder(ctx.tx, ctx.appid, r.rebookingTargetId, r.ownerId);
      if ((target.status === 'SUBMITTED' && !target.paymentReview) || target.paymentStatus === 'CLOSED') return;
    }
    if (ctx.tripSuspended || ctx.order.suspension || ctx.order.status !== 'PAID'
      || ctx.order.paymentReview || ctx.order.paymentStatus !== 'PAID' || ctx.order.inventoryStatus !== 'SOLD'
      || r.ownerId !== ctx.order.ownerId || !await coordinated(store, ctx)) {
      throw new ConflictException('订单或陪同状态待核对');
    }
    const pending = await ctx.tx.query(
      `SELECT id FROM cloud_bus_refunds WHERE appid=$1 AND order_id=$2 AND id<>$3
       AND state IN ('COORDINATION','PENDING','APPROVED','PROCESSING','REVIEW') LIMIT 1`, [ctx.appid, r.orderId, id],
    );
    if (pending.rows.length) throw new ConflictException('订单已有售后待处理');
    const incident = await ctx.tx.query(
      "SELECT 1 FROM cloud_bus_events WHERE appid=$1 AND order_id=$2 AND action='INCIDENT_REGISTERED' LIMIT 1",
      [ctx.appid, r.orderId],
    );
    if (incident.rows.length) throw new ConflictException('订单有途中异常记录');
    const tickets = await store.tickets(ctx);
    if (tickets.some(t => t.careRefundedFen)) throw new ConflictException('订单有途中退款记录');
    if (tickets.some(t => !['ISSUED', 'CHECKED_IN', 'REFUNDED'].includes(t.state)
      && !r.lines.some(l => l.ticketId === t.id))) throw new ConflictException('订单存在其他售后');
    for (const line of r.lines) {
      const cost = refundCost(line.paidFen, line.rate);
      if (line.rate !== refundRate(ctx.order.selection.originDepartureAt, Date.parse(line.appliedAt), 'PASSENGER')
        || line.refundFen !== cost.refundFen || line.feeFen !== cost.feeFen) throw new ConflictException('票款明细待核对');
    }
    totalFen = (await checkedPayment(store, gateway, ctx, r)).amountFen;
    notifyUrl = gateway.client().refundNotifyUrl;
  } catch (e) {
    if (!(e instanceof NotFoundException || e instanceof ConflictException || e instanceof ServiceUnavailableException)) throw e;
    r.selfService = false;
    r.manualReviewReason = e.message;
    r.version++;
    await store.saveRefund(ctx, r);
    await store.event(ctx, selfRefundActor, 'SELF_REFUND_MANUAL_REVIEW');
    return;
  }
  r.state = 'PROCESSING';
  r.executionPolicy = selfRefundPolicy;
  r.reviewedBy = selfRefundActor;
  r.reviewReason = '本人申请，订单及票款规则校验通过';
  r.executedBy = selfRefundActor;
  r.notifyUrl = notifyUrl;
  r.lastSubmittedAt = Date.now();
  r.version++;
  await store.saveRefund(ctx, r);
  await store.event(ctx, selfRefundActor, 'SELF_REFUND_EXECUTION_PREPARED');
  return { refund: r, totalFen };
}
