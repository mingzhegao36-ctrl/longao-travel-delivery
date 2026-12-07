import { ConflictException } from '@nestjs/common';
import type { AdminRequest } from './admin-http.js';
import { object, text } from './admin-http.js';
import { audit, session } from './admin-session.js';
import { requireBusiness } from './admin-business-policy.js';
import type { CloudBusPaymentsService } from './cloud-bus-payments.service.js';
import { finishUnpaidOrder, paymentCheckIntervalMs } from './cloud-payment-close.js';
import { registerUnticketedRefund } from './cloud-unticketed-refund.js';
import { paymentResult } from './cloud-money-validation.js';
import type { MoneyContext, Payment } from './cloud-ticket-types.js';
import { sameStaffActor } from './staff-identity.js';
import { WechatPayApiError } from './wechat-pay-client.js';

async function reviewer(ctx: MoneyContext, req: AdminRequest) {
  const { principal } = await session(ctx.tx, req, true, true, true);
  requireBusiness(principal, ['admin.refunds.review'], ctx.order.selection.tripId);
  const actor = principal.staff!.canonicalActorId;
  if (await sameStaffActor(ctx.tx, ctx.appid, ctx.order.ownerId, actor)) {
    throw new ConflictException('不能办理本人订单的收款异常');
  }
  return { principal, actor };
}

function confirmable(ctx: MoneyContext, payment?: Payment) {
  const first = payment?.firstMissingAfterDeadlineAt;
  if (ctx.order.status !== 'SUBMITTED' || payment?.state !== 'REVIEW' || payment.transactionId
    || payment.reviewReason !== 'ORDER_NOT_EXIST' || !first || first < Date.parse(ctx.order.reservation.paymentDeadline)
    || Date.now() < first + paymentCheckIntervalMs) {
    throw new ConflictException('请于支付截止后复查原单，两次查无交易须间隔至少一分钟');
  }
  return payment;
}

export async function handlePaymentException(
  payments: CloudBusPaymentsService, req: AdminRequest, orderId: string, ownerId: string, input: unknown,
) {
  const body = object(input, ['action'], ['evidenceRef']);
  const action = text(body.action);
  if (action === 'REGISTER_REFUND') {
    await payments.store.transaction(orderId, ownerId, async ctx => {
      const { principal } = await reviewer(ctx, req);
      const p = await payments.store.payment(ctx);
      if (!p) throw new ConflictException('未找到收款凭证');
      if (p.unticketedRefundId) return;
      await registerUnticketedRefund(payments.store, ctx, p);
      await audit(ctx.tx, principal, 'UNTICKETED_REFUND_REGISTERED', orderId, '原收款待退款');
    });
    return;
  }
  if (action === 'RECHECK') {
    await payments.store.transaction(orderId, ownerId, async ctx => {
      await reviewer(ctx, req);
      if (ctx.order.paymentReview !== 'ORDER_NOT_EXIST') throw new ConflictException('请刷新异常订单');
    });
    await payments.recover(ownerId, orderId);
    return;
  }
  if (action !== 'CONFIRM_MISSING') throw new ConflictException('办理动作无效');
  const evidence = text(body.evidenceRef, 4, 64);
  if (!/^[a-zA-Z0-9_-]+$/.test(evidence)) throw new ConflictException('核对凭证编号仅支持字母、数字、短横线和下划线');
  const previous = await payments.store.transaction(orderId, ownerId, async ctx => {
    await reviewer(ctx, req);
    if (ctx.order.closeEvidence === 'WECHAT_MISSING_RECONCILED') return undefined;
    return confirmable(ctx, await payments.store.payment(ctx));
  });
  if (!previous) return;
  payments.gateway.assertAccount(previous);
  let raw: unknown;
  let missing = false;
  try {
    raw = await payments.gateway.client().query(previous.tradeNo);
  } catch (error) {
    if (!(error instanceof WechatPayApiError) || error.status !== 404 || error.code !== 'ORDER_NOT_EXIST') throw error;
    missing = true;
  }
  const queriedAt = Date.now();
  await payments.store.transaction(orderId, ownerId, async ctx => {
    const { principal, actor } = await reviewer(ctx, req);
    if (ctx.order.closeEvidence === 'WECHAT_MISSING_RECONCILED') return;
    const current = confirmable(ctx, await payments.store.payment(ctx));
    if (current.tradeNo !== previous.tradeNo || current.merchantId !== previous.merchantId
      || current.appId !== previous.appId || Date.now() - queriedAt > paymentCheckIntervalMs) {
      throw new ConflictException('原交易或查单时效发生变化，请重新核对');
    }
    if (missing) {
      await finishUnpaidOrder(payments.store, ctx, current, current.closeReason || 'EXPIRE', 'WECHAT_MISSING_RECONCILED', actor);
      await audit(ctx.tx, principal, 'PAYMENT_MISSING_RECONCILED', orderId, evidence);
      return;
    }
    const result = paymentResult(raw, current);
    if (result.trade_state === 'SUCCESS') {
      await payments.accept(ctx, raw);
    } else if (result.trade_state === 'CLOSED') {
      await finishUnpaidOrder(payments.store, ctx, current, current.closeReason || 'EXPIRE', 'WECHAT_CLOSED', actor);
    } else {
      throw new ConflictException('渠道已有原单，请重新核对渠道状态');
    }
    await audit(ctx.tx, principal, 'PAYMENT_RECONCILED_BY_QUERY', orderId, evidence);
  });
}
