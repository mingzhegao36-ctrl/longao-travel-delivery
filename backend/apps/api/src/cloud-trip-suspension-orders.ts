import { ticketRefundableFen } from './cloud-refund-custom.js';
import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { TripSuspension } from './catalog.service.js';
import { closeUnpaidOrder } from './cloud-bus-order-close.js';
import { CloudTicketStore, digest } from './cloud-ticket-store.js';
import type { CloudRefund, CloudTicket, MoneyContext, RefundLine } from './cloud-ticket-types.js';

export async function orderRefunds(store: CloudTicketStore, ctx: MoneyContext) {
  const rows = (await ctx.tx.query<{ id: string; body: string }>(
    'SELECT id,body FROM cloud_bus_refunds WHERE appid=$1 AND order_id=$2 ORDER BY id',
    [ctx.appid, ctx.order.id],
  )).rows;
  return rows.map(row => store.open<CloudRefund>('refund', ctx.appid, row.id, row.body));
}

function lineFor(ticket: CloudTicket, amount: number, at: string, paidFen = ticket.unitFareFen): RefundLine {
  return {
    ticketId: ticket.id,
    nameMasked: Array.from(ticket.name)[0] + '**',
    paidFen,
    refundFen: amount,
    feeFen: 0,
    rate: 0,
    appliedAt: at,
  };
}

async function createClaim(store: CloudTicketStore, ctx: MoneyContext, kind: 'TRIP_SUSPENSION' | 'SUSPENSION_FEE_RETURN',
  lines: RefundLine[], at: string) {
  if (!lines.length) return;
  const requestKey = 'stop_' + digest([ctx.order.id, kind, lines.map(line => line.ticketId).sort()]);
  const refund: CloudRefund = {
    kind,
    id: randomUUID(),
    orderId: ctx.order.id,
    ownerId: ctx.order.ownerId,
    requestKey,
    payloadHash: digest([kind, lines]),
    state: 'PENDING',
    amountFen: lines.reduce((sum, line) => sum + line.refundFen, 0),
    feeFen: 0,
    createdAt: at,
    reason: kind === 'TRIP_SUSPENSION' ? '公司始发前整班停运，全额原路退款' : '公司停运，补退原申请已扣手续费',
    version: 1,
    lines,
    mode: 'WECHAT_PAY',
  };
  await store.saveRefund(ctx, refund);
  await store.event(ctx, 'system', kind + '_REFUND_CREATED');
}

// Runs under the same transaction as the original refund result. Never makes a payment gateway request.
export async function syncSuspensionRefunds(store: CloudTicketStore, ctx: MoneyContext) {
  const marker = ctx.order.suspension;
  if (!marker || ctx.order.status !== 'PAID' || !marker.eligibleTickets.length) return;
  const payment = await store.payment(ctx);
  if (payment?.state !== 'PAID' || !payment.transactionId || payment.amountFen !== ctx.order.amountDueFen) {
    throw new ConflictException('停运退款缺少原收款凭证');
  }
  const refunds = await orderRefunds(store, ctx);
  const tickets = await store.tickets(ctx);
  const full: RefundLine[] = [];
  const fees: RefundLine[] = [];
  for (const id of marker.eligibleTickets) {
    const ticket = tickets.find(item => item.id === id);
    if (!ticket) throw new ConflictException('原停运票券缺失');
    const related = refunds.filter(r => r.lines.some(line => line.ticketId === id));
    const active = related.some(r => !['SUCCEEDED', 'WITHDRAWN', 'REJECTED'].includes(r.state));
    if (active) continue;
    if (ticket.state === 'REFUNDED') {
      const completed = related.filter(r => r.state === 'SUCCEEDED').flatMap(r => r.lines.filter(line => line.ticketId === id));
      if (!completed.length) throw new ConflictException('已退票缺少可信退款记录');
      const due = ticket.unitFareFen - completed.reduce((sum, line) => sum + line.refundFen, 0);
      if (due < 0) throw new ConflictException('累计退款超过票面实付');
      if (due) fees.push(lineFor(ticket, due, marker.confirmedAt));
    } else {
      if (!['ISSUED', 'CHECKED_IN'].includes(ticket.state)) throw new ConflictException('票券占用与退款记录不一致');
      const balance = ticketRefundableFen(ticket);
      full.push(lineFor(ticket, balance, marker.confirmedAt, balance));
      ticket.state = 'REFUND_PENDING';
      await store.saveTicket(ctx, ticket);
    }
  }
  await createClaim(store, ctx, 'TRIP_SUSPENSION', full, marker.confirmedAt);
  await createClaim(store, ctx, 'SUSPENSION_FEE_RETURN', fees, marker.confirmedAt);
}

export async function suspendOrder(store: CloudTicketStore, ctx: MoneyContext, decision: TripSuspension) {
  const tickets = await store.tickets(ctx);
  ctx.order.suspension = {
    confirmedAt: decision.confirmedAt,
    eligibleTickets: tickets.filter(ticket => ticket.state !== 'REFUNDED').map(ticket => ticket.id),
  };
  if (ctx.order.status === 'SUBMITTED') {
    const payment = await store.payment(ctx);
    if (!payment) {
      await closeUnpaidOrder(ctx.tx, ctx.appid, ctx.order, 'CANCEL');
    } else {
      payment.closeReason = 'CANCEL';
      delete payment.parameters;
      ctx.order.closeReason = 'CANCEL';
      await store.savePayment(ctx, payment);
    }
  }
  if (ctx.order.status === 'PAID') {
    for (const refund of await orderRefunds(store, ctx)) {
      if (refund.kind === 'ADMIN_FEE_RETURN') continue;
      if (!['PENDING', 'COORDINATION', 'APPROVED'].includes(refund.state) || refund.executedBy) continue;
      refund.state = 'WITHDRAWN';
      refund.version += 1;
      refund.reviewReason = '公司整班停运，原未执行申请转为停运全额退款';
      await store.saveRefund(ctx, refund);
      for (const line of refund.lines) {
        const ticket = tickets.find(item => item.id === line.ticketId);
        if (!ticket || ticket.state !== 'REFUND_PENDING') throw new ConflictException('原申请占票不一致');
        ticket.state = ticket.checkedAt ? 'CHECKED_IN' : 'ISSUED';
        await store.saveTicket(ctx, ticket);
      }
      await store.event(ctx, decision.actorId, 'REFUND_REPLACED_BY_SUSPENSION');
    }
    await syncSuspensionRefunds(store, ctx);
  }
  await store.event(ctx, decision.actorId, 'TRIP_SUSPENDED');
}

