import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { textField } from './cloud-money-validation.js';
import { audit, session } from './admin-session.js';
import { allowed } from './admin-business-policy.js';
import { object, text, uuid, version, type AdminRequest } from './admin-http.js';
import { sameStaffActor } from './staff-identity.js';
import { isWebRefundOwner } from './staff-refund-authorization.js';
import { orderRefunds } from './cloud-trip-suspension-orders.js';
import { digest, type CloudTicketStore } from './cloud-ticket-store.js';
import type { CloudRefund, MoneyContext, Payment } from './cloud-ticket-types.js';
import { requireRefundBudget } from './cloud-refund-budget.js';
import { settleClaims, verifyClaims } from './cloud-refund-claims.js';
import { feeReturnView, reconcileFeeLedger } from './cloud-fee-return-policy.js';
import type { CloudWechatGateway } from './cloud-wechat-gateway.js';
import { wechatOrderRefunds } from './wechat-order-refunds.js';

export function mayApproveFeeReturn(p: Awaited<ReturnType<typeof session>>['principal'], tripId: string) {
  return isWebRefundOwner(p) && allowed(p, ['admin.refunds.review'], tripId);
}
async function operator(ctx: MoneyContext, req: AdminRequest) {
  const { principal } = await session(ctx.tx, req, true, true, true);
  const actor = principal.staff?.canonicalActorId;
  if (!actor || principal.staff?.appid !== ctx.appid || !mayApproveFeeReturn(principal, ctx.order.selection.tripId)
    || await sameStaffActor(ctx.tx, ctx.appid, ctx.order.ownerId, actor)) throw new ForbiddenException('无权办理该订单手续费补退');
  return { principal, actor };
}
export async function approveFeeReturn(store: CloudTicketStore, req: AdminRequest, orderId: string, id: string, input: unknown) {
  const body = object(input, ['version', 'reason', 'ticketIds', 'amountFen']);
  const sourceVersion = version(body.version);
  const reason = textField(body.reason, 200);
  if (!Array.isArray(body.ticketIds) || !body.ticketIds.length || new Set(body.ticketIds).size !== body.ticketIds.length)
    throw new BadRequestException('请选择需要补退的票券');
  const ids = body.ticketIds.map(uuid).sort();
  return store.transaction(orderId, undefined, async ctx => {
    const { principal, actor } = await operator(ctx, req);
    const source = await store.refund(ctx, id);
    if (source.orderId !== orderId || source.ownerId !== ctx.order.ownerId) throw new ConflictException('退款与原订单不一致');
    const related = await orderRefunds(store, ctx);
    const hash = digest([actor, sourceVersion, reason, body.amountFen, ids]);
    const existing = related.find(r => r.kind === 'ADMIN_FEE_RETURN' && r.sourceRefundId === id
      && r.lines.length === ids.length && r.lines.every(l => ids.includes(l.ticketId)));
    if (existing && existing.payloadHash === hash) return;
    if (source.version !== sourceVersion || existing) throw new ConflictException('退款申请已变化，请核对原补退单');
    const lines = feeReturnView(source, related).lines.filter(l => ids.includes(l.ticketId));
    const amountFen = lines.reduce((sum, line) => sum + line.feeFen, 0);
    if (lines.length !== ids.length || body.amountFen !== amountFen) throw new ConflictException('可补退票券或金额已变化');
    const payment = await requireRefundBudget(store, ctx, amountFen);
    const tickets = await store.tickets(ctx);
    const at = new Date().toISOString();
    const childId = randomUUID();
    const child: CloudRefund = { id: childId, kind: 'ADMIN_FEE_RETURN', sourceRefundId: id,
      orderId, ownerId: ctx.order.ownerId, amountFen, feeFen: 0, reason, requestedBy: actor, reviewedBy: actor,
      createdAt: at, reviewReason: reason, state: 'APPROVED', requestKey: 'fee_' + childId, payloadHash: hash, version: 1, mode: 'WECHAT_PAY',
      lines: lines.map(l => ({ ...l, paidFen: tickets.find(t => t.id === l.ticketId)?.unitFareFen ?? 0,
        feeFen: 0, rate: 0, refundFen: l.feeFen, appliedAt: at })) };
    await verifyClaims(store, ctx, child, payment);
    await store.saveRefund(ctx, child);
    await store.event(ctx, actor, 'FEE_RETURN_APPROVED');
    await audit(ctx.tx, principal, 'FEE_RETURN_APPROVED', child.id, '核准退还已扣手续费', null, 1);
  });
}
export async function readFeeEvidence(store: CloudTicketStore, orderId: string, gateway: CloudWechatGateway) {
  const payment = await store.readOrder(orderId, undefined, ctx => store.payment(ctx));
  if (!payment?.transactionId) throw new ConflictException('缺少原微信收款凭证');
  gateway.assertAccount(payment);
  return { payment, rows: await wechatOrderRefunds(payment) };
}
export function verifyFeeEvidence(payment: Payment, evidence: Awaited<ReturnType<typeof readFeeEvidence>>) {
  const before = evidence.payment;
  if (payment.transactionId !== before.transactionId || payment.amountFen !== before.amountFen
    || payment.tradeNo !== before.tradeNo || payment.appId !== before.appId || payment.merchantId !== before.merchantId)
    throw new ConflictException('微信收款凭证已变化');
}
export async function registerFeeReceipt(store: CloudTicketStore, req: AdminRequest, child: CloudRefund,
  input: unknown, gateway: CloudWechatGateway) {
  const body = object(input, ['version', 'reference', 'amountFen']);
  const reference = text(body.reference, 1, 64);
  if (child.kind !== 'ADMIN_FEE_RETURN') throw new ConflictException('仅可登记手续费补退单');
  await store.readOrder(child.orderId, undefined, ctx => operatorRead(ctx, req));
  const evidence = await readFeeEvidence(store, child.orderId, gateway);
  await store.transaction(child.orderId, undefined, async ctx => {
    const { principal, actor } = await operator(ctx, req);
    const r = await store.refund(ctx, child.id);
    if (r.state === 'SUCCEEDED' && r.externalNumber && [r.refundId, r.externalNumber].includes(reference)) return;
    if (r.state !== 'APPROVED' || r.executedBy || r.version !== body.version || r.amountFen !== body.amountFen)
      throw new ConflictException('请重新核对补退状态与金额');
    const payment = await requireRefundBudget(store, ctx, r.amountFen, r.id);
    verifyFeeEvidence(payment, evidence);
    const found = reconcileFeeLedger(evidence.rows, await orderRefunds(store, ctx), r, reference);
    if (!found) throw new ConflictException('未找到对应微信成功退款记录');
    await settleClaims(store, ctx, r, payment);
    r.externalNumber = found.number;
    r.externalSettledAt = found.settledAt;
    r.refundId = found.id;
    r.providerState = 'SUCCESS';
    r.state = 'SUCCEEDED';
    r.executedBy = actor;
    r.version++;
    await store.saveRefund(ctx, r);
    await store.event(ctx, actor, 'FEE_RETURN_RECEIPT_RECORDED');
    await audit(ctx.tx, principal, 'FEE_RETURN_RECEIPT_RECORDED', r.id, '核对微信回执后登记补退', r.version - 1, r.version);
  });
}
async function operatorRead(ctx: MoneyContext, req: AdminRequest) {
  const { principal } = await session(ctx.tx, req);
  if (!mayApproveFeeReturn(principal, ctx.order.selection.tripId)) throw new ForbiddenException('无权登记退款');
}
