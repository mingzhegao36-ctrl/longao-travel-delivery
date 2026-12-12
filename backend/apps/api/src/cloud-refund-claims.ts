import { ticketRefundableFen } from './cloud-refund-custom.js';
import { verifyCareClaim, settleCareClaim } from './cloud-aftersales-claims.js';
import { ConflictException } from '@nestjs/common';
import { CloudTicketStore } from './cloud-ticket-store.js';
import type { CloudRefund, MoneyContext, Payment } from './cloud-ticket-types.js';
import { settleUnticketedRefund, validateUnticketedRefund } from './cloud-unticketed-refund.js';

export async function coordinated(store: CloudTicketStore, ctx: MoneyContext, removed: string[] = []) {
  const remaining = (await store.tickets(ctx)).filter(t =>
    !['REFUND_PENDING', 'REFUNDED'].includes(t.state) && !removed.includes(t.id));
  return !remaining.some(t => t.ticketType === 'CHILD_HALF') || remaining.some(t => t.eligibleCompanion);
}

export function acceptsPayment(r: CloudRefund, p?: Payment): p is Payment {
  return !!p?.transactionId && (p.state === 'PAID' || (r.kind === 'UNTICKETED_PAYMENT' && p.state === 'REVIEW'));
}

async function feeReturn(store: CloudTicketStore, ctx: MoneyContext, r: CloudRefund) {
  const rows = (await ctx.tx.query<{ id: string; body: string }>(
    `SELECT id,body FROM cloud_bus_refunds
     WHERE appid=$1 AND order_id=$2 AND state='SUCCEEDED'`, [ctx.appid, r.orderId],
  )).rows;
  const prior = rows.flatMap(row => store.open<CloudRefund>('refund', ctx.appid, row.id, row.body).lines);
  const tickets = await store.tickets(ctx);
  for (const line of r.lines) {
    const ticket = tickets.find(t => t.id === line.ticketId);
    const refunded = prior.filter(l => l.ticketId === line.ticketId);
    const paidBack = refunded.reduce((sum, l) => sum + l.refundFen, 0);
    if (!ticket || ticket.state !== 'REFUNDED' || !refunded.length || line.paidFen !== ticket.unitFareFen
      || line.feeFen || line.rate || line.refundFen <= 0 || line.refundFen !== line.paidFen - paidBack) {
      throw new ConflictException(r.kind === 'ADMIN_FEE_RETURN' ? '补退手续费与原票已退金额不符' : '停运补退与原票已退金额不符');
    }
  }
}

export async function verifyClaims(store: CloudTicketStore, ctx: MoneyContext, r: CloudRefund, payment: Payment) {
  if (r.kind === 'UNTICKETED_PAYMENT') return validateUnticketedRefund(store, ctx, r, payment);
  if (!r.lines.length || new Set(r.lines.map(l => l.ticketId)).size !== r.lines.length
    || r.lines.reduce((sum, l) => sum + l.refundFen, 0) !== r.amountFen) {
    throw new ConflictException('退款票款明细不完整');
  }
  if (r.kind === 'JOURNEY_CARE') {
    await verifyCareClaim(store, ctx, r);
    return;
  }
  if (r.kind === 'SUSPENSION_FEE_RETURN' || r.kind === 'ADMIN_FEE_RETURN') return feeReturn(store, ctx, r);
  const tickets = await store.tickets(ctx);
  if (r.lines.some(line => !tickets.some(ticket => ticket.id === line.ticketId
    && ticket.state === 'REFUND_PENDING' && line.paidFen === ticketRefundableFen(ticket)
    && Number.isSafeInteger(line.refundFen) && line.refundFen >= 0 && line.refundFen <= line.paidFen
    && line.feeFen === line.paidFen - line.refundFen))
    || (r.kind === 'TRIP_SUSPENSION' && r.lines.some(line =>
      line.rate || line.feeFen || line.refundFen !== line.paidFen))) {
    throw new ConflictException('退票占用或原票款变化');
  }
  await store.reservations(ctx, 'SOLD', ctx.order.reservation.seats - (ctx.order.refundedSeats || 0));
}

export async function settleClaims(store: CloudTicketStore, ctx: MoneyContext, r: CloudRefund, payment: Payment) {
  const order = ctx.order;
  const totalRefunded = (order.refundedFen || 0) + r.amountFen;
  if (totalRefunded > payment.amountFen) throw new ConflictException('退款超过原款');
  await verifyClaims(store, ctx, r, payment);
  if (r.kind === 'UNTICKETED_PAYMENT') return settleUnticketedRefund(store, ctx, r, payment);
  order.refundedFen = totalRefunded;
  if (r.kind === 'JOURNEY_CARE') return settleCareClaim(store, ctx, r);
  if (r.kind === 'SUSPENSION_FEE_RETURN' || r.kind === 'ADMIN_FEE_RETURN') return;
  const remaining = order.reservation.seats - (order.refundedSeats || 0);
  const left = remaining - r.lines.length;
  if (left < 0) throw new ConflictException('退款超过原座位数');
  const tickets = (await store.tickets(ctx)).filter(t => r.lines.some(line => line.ticketId === t.id));
  for (const t of tickets) {
    t.state = 'REFUNDED';
    await store.saveTicket(ctx, t);
  }
  await ctx.tx.query(
    'UPDATE cloud_bus_reservations SET seats=$1,state=$2 WHERE appid=$3 AND order_id=$4',
    [left, left ? 'SOLD' : 'RELEASED', ctx.appid, order.id],
  );
  order.refundedSeats = (order.refundedSeats || 0) + tickets.length;
  order.inventoryStatus = left ? 'SOLD' : 'RELEASED';
}
