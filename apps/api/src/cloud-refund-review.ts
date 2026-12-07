import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { Principal } from './access.js';
import { CloudTicketStore, digest } from './cloud-ticket-store.js';
import { allocateCustomRefundLines, refundCustomAmountFen, ticketRefundableFen } from './cloud-refund-custom.js';
import { record } from './cloud-money-validation.js';
import type { MoneyContext } from './cloud-ticket-types.js';
import { currentRefundActor, isWebRefundOwner } from './staff-refund-authorization.js';
import { sameStaffActor } from './staff-identity.js';
import { coordinated, verifyClaims } from './cloud-refund-claims.js';
import { requireRefundBudget } from './cloud-refund-budget.js';
import { refundView } from './cloud-refund-attempts.js';
import { restoreTickets } from './cloud-refund-withdrawal.js';

export function refundReviewInput(input: unknown) {
  const data = record(input);
  if (data.waiveFee !== undefined && typeof data.waiveFee !== 'boolean') {
    throw new BadRequestException('免手续费标记须为布尔值');
  }
  if (data.waiveFee === true && data.action !== 'APPROVE') {
    throw new BadRequestException('仅批准退款时可以免除手续费');
  }
  if (Object.hasOwn(data, 'customAmountFen')) {
    refundCustomAmountFen(data, true);
    if (data.action !== 'APPROVE' || data.waiveFee === true) {
      throw new BadRequestException('自定义金额仅可用于批准，且不能同时选择免手续费');
    }
  }
  if (typeof data.reason !== 'string' || !data.reason.trim()) {
    throw new BadRequestException('请填写审核原因');
  }
  if (data.reason.length > 200) {
    throw new BadRequestException('审核原因不能超过200字');
  }
  if (/[\u0000-\u001f\u007f]/.test(data.reason)) {
    throw new BadRequestException('审核原因不能包含换行或控制字符');
  }
  const reason = data.reason.trim();
  if (data.action !== 'APPROVE' && data.action !== 'REJECT') throw new ConflictException('审核动作无效');
  return { data, reason };
}

export async function reviewRefundIn(
  store: CloudTicketStore, ctx: MoneyContext, p: Principal, id: string,
  data: ReturnType<typeof record>, reason: string,
) {
  const { actor, principal } = await currentRefundActor(ctx, p, 'admin.refunds.review');
  const r = await store.refund(ctx, id);
  const custom = Object.hasOwn(data, 'customAmountFen');
  const customAmountFen = refundCustomAmountFen(data, custom);
  const adjustsAmount = data.waiveFee === true || custom;
  if (adjustsAmount && !isWebRefundOwner(principal)) {
    throw new ForbiddenException(custom ? '无自定义退款金额权限' : '无免手续费退款权限');
  }
  if (adjustsAmount && r.kind) {
    throw new ConflictException(custom ? '系统退款不支持调整核准金额' : '系统退款不支持审核免手续费');
  }
  if (await sameStaffActor(ctx.tx, ctx.appid, r.ownerId, actor)) {
    throw new ConflictException('职责分离不满足：不能审核本人订单的退款');
  }
  if (r.requestedBy && await sameStaffActor(ctx.tx, ctx.appid, r.requestedBy, actor)
    && !(['ADMIN_FULL', 'ADMIN_CUSTOM'].includes(r.feePolicy || '') && isWebRefundOwner(principal))) {
    throw new ConflictException('不能审核本人代申请的退款');
  }
  const legacyHash = digest({ actor, data });
  const hash = custom
    ? digest({ actor, version: data.version, action: data.action, reason, feePolicy: 'ADMIN_CUSTOM', customAmountFen })
    : data.waiveFee === true
    ? digest({ actor, version: data.version, action: data.action, reason, waiveFee: true })
    : legacyHash;
  if (r.reviewHash === hash || (!custom && r.reviewHash === legacyHash)) return refundView(r);
  if (r.ownerId === actor || r.version !== data.version || !['PENDING', 'COORDINATION'].includes(r.state)) {
    throw new ConflictException('审核状态、版本或职责分离不满足');
  }
  if (r.kind && data.action === 'REJECT') throw new ConflictException('应退原款须核实后原路退回');
  if (!r.kind && ctx.tripSuspended) throw new ConflictException('班次已停运，请刷新停运退款申请');
  if (!r.kind && data.action === 'APPROVE' && !await coordinated(store, ctx)) throw new ConflictException('剩余儿童陪同不足');
  if (adjustsAmount) {
    const tickets = await store.tickets(ctx);
    for (const line of r.lines) {
      const ticket = tickets.find(t => t.id === line.ticketId);
      if (!ticket || line.paidFen !== ticketRefundableFen(ticket)) {
        throw new ConflictException('原票可退余额已变化，请重新核对');
      }
    }
    const lines = custom ? allocateCustomRefundLines(r.lines, customAmountFen)
      : r.lines.map(line => ({ ...line, rate: 0, feeFen: 0, refundFen: line.paidFen }));
    const amountFen = lines.reduce((sum, line) => sum + line.refundFen, 0);
    const payment = await requireRefundBudget(store, ctx, amountFen, r.id);
    await verifyClaims(store, ctx, { ...r, lines, amountFen }, payment);
    r.lines = lines;
    r.feeFen = lines.reduce((sum, line) => sum + line.feeFen, 0);
    r.amountFen = amountFen;
    r.feePolicy = custom ? 'ADMIN_CUSTOM' : 'ADMIN_FULL';
  }
  r.state = data.action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
  r.reviewedBy = actor;
  r.reviewReason = reason;
  r.reviewHash = hash;
  r.version += 1;
  if (r.state === 'REJECTED') await restoreTickets(store, ctx, r, r.lines);
  await store.saveRefund(ctx, r);
  await store.event(ctx, actor, 'REFUND_' + String(data.action));
  if (data.waiveFee === true) await store.event(ctx, actor, 'REFUND_FEE_WAIVED_APPROVED');
  if (custom) await store.event(ctx, actor, 'REFUND_CUSTOM_AMOUNT_APPROVED');
  return refundView(r);
}
