import { ConflictException } from '@nestjs/common';
import { record } from './cloud-money-validation.js';
import { tradeNumber, uuidNumber } from './cloud-ticket-store.js';
import type { CloudRefund, Payment } from './cloud-ticket-types.js';

export function attemptNumber(r: CloudRefund) {
  if (r.externalNumber) return r.externalNumber;
  const base = tradeNumber(r.id);
  const count = r.closedAttempts?.length || 0;
  return count ? base + '_' + count : base;
}

export function refundFromNumber(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{32}(?:_[1-9][0-9]{0,8})?$/.test(value)) {
    throw new ConflictException('商户退款单号无效');
  }
  return uuidNumber(value.slice(0, 32));
}

export function refundView(r: CloudRefund) {
  const { externalNumber, externalSettledAt, ownerId, requestKey, payloadHash, reviewHash, refundId, notifyUrl, executionPolicy,
    closedAttempts, withdrawals, selfService, manualReviewReason, ...visible } = r;
  return visible;
}

export function checkReplacement(r: CloudRefund, version: unknown, amount: unknown) {
  if (r.state !== 'REVIEW' || r.providerState !== 'CLOSED' || !r.refundId || !r.closedAt
    || !r.executedBy || amount !== r.amountFen || version !== r.version || r.amountFen <= 0) {
    throw new ConflictException('请先查询原退款，确认微信已关闭并核对金额与版本');
  }
}

export function replaceAttempt(r: CloudRefund, actor: string, reason: string) {
  r.closedAttempts = [...(r.closedAttempts || []), {
    number: attemptNumber(r), refundId: r.refundId!, closedAt: r.closedAt!,
    providerAcceptedAt: r.providerAcceptedAt, replacedAt: new Date().toISOString(), actor, reason,
  }];
  delete r.refundId;
  delete r.providerAcceptedAt;
  delete r.closedAt;
  delete r.providerState;
}

export function receipt(r: CloudRefund, payment: Payment, raw: unknown, notification: boolean) {
  const result = record(raw);
  const amount = record(result.amount);
  const status = String(notification ? result.refund_status : result.status);
  const currencyValid = amount.currency === 'CNY' || (notification && amount.currency === undefined);
  if (result.out_trade_no !== payment.tradeNo || result.transaction_id !== payment.transactionId
    || amount.total !== payment.amountFen || amount.refund !== r.amountFen || !currencyValid
    || typeof result.refund_id !== 'string' || !result.refund_id
    || (result.mchid !== undefined && result.mchid !== payment.merchantId)
    || (notification && result.mchid !== payment.merchantId)
    || !['SUCCESS', 'PROCESSING', 'CLOSED', 'ABNORMAL'].includes(status)) {
    throw new ConflictException('退款回执与原款不一致');
  }
  if (result.out_refund_no !== attemptNumber(r)) {
    const previous = r.closedAttempts?.find(a => a.number === result.out_refund_no);
    if (previous?.refundId !== result.refund_id || status === 'SUCCESS') {
      throw new ConflictException('退款单号与当前或已关闭的退款尝试不符');
    }
    return null;
  }
  if (r.refundId && r.refundId !== result.refund_id) throw new ConflictException('退款凭证冲突');
  const created = result.create_time;
  const dated = typeof created === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(created)
    && Number.isFinite(Date.parse(created));
  return {
    id: result.refund_id,
    status: status as NonNullable<CloudRefund['providerState']>,
    acceptedAt: dated ? new Date(created).toISOString() : undefined,
  };
}
