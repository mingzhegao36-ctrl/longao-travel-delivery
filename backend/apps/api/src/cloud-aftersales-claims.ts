import { ticketRefundableFen } from './cloud-refund-custom.js';
import { ConflictException } from '@nestjs/common';
import type { CloudTicketStore } from './cloud-ticket-store.js';
import type { CloudRefund, MoneyContext } from './cloud-ticket-types.js';
import { careRecord, saveCare } from './cloud-aftersales-store.js';

export async function requireRebookingTarget(store: CloudTicketStore, ctx: MoneyContext, r: CloudRefund) {
  if (r.kind !== 'REBOOKING') return;
  if (!r.rebookingTargetId) throw new ConflictException('改签关联不完整');
  const target = await store.loadOrder(ctx.tx, ctx.appid, r.rebookingTargetId, r.ownerId);
  const linked = { ...ctx, order: target };
  const payment = await store.payment(linked);
  const tickets = await store.tickets(linked);
  if (target.suspension || target.paymentReview || target.status !== 'PAID' || target.paymentStatus !== 'PAID'
    || target.inventoryStatus !== 'SOLD'
    || target.rebooking?.refundId !== r.id || target.rebooking.sourceOrderId !== r.orderId
    || payment?.state !== 'PAID' || !payment.transactionId || payment.amountFen !== target.amountDueFen
    || tickets.length !== target.reservation.seats || tickets.some(t => !['ISSUED', 'CHECKED_IN'].includes(t.state))) {
    throw new ConflictException('新票尚未确认付款或票券存在异常，不能执行原票退款');
  }
  await store.reservations(linked, 'SOLD', target.reservation.seats);
}
export async function requireRebookingOriginal(store: CloudTicketStore, ctx: MoneyContext) {
  const link = ctx.order.rebooking;
  if (!link) return;
  const source = await store.loadOrder(ctx.tx, ctx.appid, link.sourceOrderId, ctx.order.ownerId);
  const refund = await store.refund({ ...ctx, order: source }, link.refundId);
  if (refund.state !== 'SUCCEEDED') throw new ConflictException('原票改签退款未完成，请先核对改签进度');
}
export async function verifyCareClaim(store: CloudTicketStore, ctx: MoneyContext, r: CloudRefund) {
  if (!r.careId) throw new ConflictException('途中售后关联缺失');
  const care = await careRecord(store, ctx, r.careId);
  if (care.refundId !== r.id || !['PROCESSING', 'SUCCEEDED'].includes(care.state)
    || care.amountFen !== r.amountFen || care.lines.length !== r.lines.length) {
    throw new ConflictException('途中售后方案与退款不一致');
  }
  const tickets = await store.tickets(ctx);
  for (const line of care.lines) {
    const ticket = tickets.find(t => t.id === line.ticketId);
    const refundLine = r.lines.find(l => l.ticketId === line.ticketId);
    if (!ticket || ticket.state !== 'CARE_PENDING' || !refundLine
      || ticketRefundableFen(ticket) !== line.baselineFen
      || refundLine.refundFen !== line.amountFen || line.amountFen > line.baselineFen) {
      throw new ConflictException('途中售后票款或占用已变化');
    }
  }
  await store.reservations(ctx, 'SOLD', ctx.order.reservation.seats - (ctx.order.refundedSeats || 0));
  return care;
}
export async function settleCareClaim(store: CloudTicketStore, ctx: MoneyContext, r: CloudRefund) {
  const care = await verifyCareClaim(store, ctx, r);
  if (!care) throw new ConflictException('途中售后方案缺失');
  const tickets = await store.tickets(ctx);
  for (const line of care.lines) {
    const ticket = tickets.find(t => t.id === line.ticketId)!;
    ticket.careRefundedFen = (ticket.careRefundedFen || 0) + line.amountFen;
    ticket.state = care.mode === 'CONTINUE' ? line.previousState : 'REFUNDED';
    await store.saveTicket(ctx, ticket);
  }
  if (care.mode === 'TERMINATE') {
    const seats = ctx.order.reservation.seats - (ctx.order.refundedSeats || 0) - care.lines.length;
    if (seats < 0) throw new ConflictException('剩余座位不一致');
    await ctx.tx.query(
      'UPDATE cloud_bus_reservations SET seats=$1,state=$2 WHERE appid=$3 AND order_id=$4',
      [seats, seats ? 'SOLD' : 'RELEASED', ctx.appid, ctx.order.id],
    );
    ctx.order.refundedSeats = (ctx.order.refundedSeats || 0) + care.lines.length;
    ctx.order.inventoryStatus = seats ? 'SOLD' : 'RELEASED';
  }
  care.state = 'SUCCEEDED';
  await saveCare(store, ctx, care, r.executedBy || 'system', 'REFUND_SUCCEEDED');
}
