import { allocateCustomRefundLines, refundCustomAmountFen, ticketRefundableFen } from './cloud-refund-custom.js';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { requireRebookingOriginal } from './cloud-aftersales-claims.js';
import { CloudTicketStore, digest } from './cloud-ticket-store.js';
import { record, textField } from './cloud-money-validation.js';
import { refundCost, refundRate, type RefundChannel } from './refund-policy.js';
import type { MoneyContext } from './cloud-ticket-types.js';
import { coordinated } from './cloud-refund-claims.js';
import { requireRefundBudget } from './cloud-refund-budget.js';

export function refundTicketIds(input: unknown) {
  const ids = record(input).ticketIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > 9) throw new ConflictException('请选择票券');
  const result = ids.map(id => textField(id, 36)).sort();
  if (new Set(result).size !== result.length) throw new ConflictException('票券不可重复');
  return result;
}
export function refundFeePolicy(input: unknown): 'STANDARD' | 'ADMIN_FULL' | 'ADMIN_CUSTOM' {
  const policy = record(input).feePolicy;
  if (policy === undefined || policy === 'STANDARD') return 'STANDARD';
  if (policy !== 'ADMIN_FULL' && policy !== 'ADMIN_CUSTOM') throw new BadRequestException('退款手续费规则无效');
  return policy;
}
export async function quoteRefundIn(
  store: CloudTicketStore,
  ctx: MoneyContext,
  ids: string[],
  feePolicy: 'STANDARD' | 'ADMIN_FULL' | 'ADMIN_CUSTOM' = 'STANDARD',
  channel: RefundChannel = 'PASSENGER',
  customAmountFen?: number,
) {
  await requireRebookingOriginal(store, ctx);
  if (ctx.tripSuspended) throw new ConflictException('班次已停运，公司将统一办理全额退款');
  const o = ctx.order;
  const payment = await store.payment(ctx);
  if (o.status !== 'PAID' || payment?.state !== 'PAID' || !payment.transactionId) {
    throw new ConflictException('原收款尚未核对');
  }
  const tickets = await store.tickets(ctx);
  const appliedAt = new Date(Date.now()).toISOString();
  if (!Number.isFinite(Date.parse(o.selection.departureAt))) {
    throw new ConflictException('上车站发车时刻无效');
  }
  if (feePolicy === 'ADMIN_CUSTOM' && channel !== 'WEB_STAFF') throw new ForbiddenException('仅指定管理员可自定义退款金额');
  const rate = refundRate(o.selection.departureAt, Date.parse(appliedAt), channel);
  const original = ids.map(id => {
    const ticket = tickets.find(t => t.id === id);
    if (!ticket || ticket.state !== 'ISSUED') throw new ConflictException('票券已核销或存在售后占用');
    const refundableFen = ticketRefundableFen(ticket);
    if (refundableFen <= 0) throw new ConflictException('所选票券已无可退余额');
    return {
      ticketId: id,
      nameMasked: Array.from(ticket.name)[0] + '**',
      paidFen: refundableFen,
      ...refundCost(refundableFen, rate),
      rate,
      appliedAt,
    };
  });
  const lines = feePolicy === 'ADMIN_CUSTOM' ? allocateCustomRefundLines(original, customAmountFen) : original;
  const amountFen = lines.reduce((sum, line) => sum + line.refundFen, 0);
  const feeFen = lines.reduce((sum, line) => sum + line.feeFen, 0);
  await requireRefundBudget(store, ctx, amountFen);
  const needsCoordination = !await coordinated(store, ctx, ids);
  if (needsCoordination) throw new ConflictException('退掉最后一名陪同成人时，请同时选择全部儿童票');
  const priceToken = digest({
    id: o.id, ids, rate, amountFen, feeFen, needsCoordination,
    ...(feePolicy !== 'STANDARD' ? { feePolicy } : {}),
    ...(feePolicy === 'ADMIN_CUSTOM' ? {
      customAmountFen, allocation: lines.map(line => [line.ticketId, line.paidFen, line.refundFen]),
    } : {}),
  });
  return { lines, amountFen, feeFen, needsCoordination, priceToken, feePolicy };
}

export function refundApplicationInput(id: string, input: unknown) {
  const data = record(input);
  const requestKey = textField(data.requestKey, 80);
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestKey))
    throw new ConflictException('请求标识无效');
  const ids = refundTicketIds(data);
  if (typeof data.reason !== 'string' || !data.reason.trim()) {
    throw new BadRequestException('请填写退票原因');
  }
  if (data.reason.length > 200) {
    throw new BadRequestException('退票原因不能超过200字');
  }
  if (/[\u0000-\u001f\u007f]/.test(data.reason)) {
    throw new BadRequestException('退票原因不能包含换行或控制字符');
  }
  const reason = data.reason.trim();
  const feePolicy = refundFeePolicy(input);
  const customAmountFen = refundCustomAmountFen(input, feePolicy === 'ADMIN_CUSTOM');
  const payloadHash = digest({
    id, ids, reason, priceToken: data.priceToken,
    ...(feePolicy !== 'STANDARD' ? { feePolicy } : {}),
    ...(feePolicy === 'ADMIN_CUSTOM' ? { customAmountFen } : {}),
  });
  return { data, requestKey, ids, reason, payloadHash, customAmountFen };
}
