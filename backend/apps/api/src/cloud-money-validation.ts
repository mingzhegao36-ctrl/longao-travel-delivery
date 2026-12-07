import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { Principal } from './access.js';
import type { Payment } from './cloud-ticket-types.js';

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('参数格式无效');
  return value as Record<string, unknown>;
}
export function textField(value: unknown, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw new BadRequestException('字段内容或长度无效');
  }
  return value.trim();
}
export function moneyPrincipal(p: Principal, role: 'USER' | 'ADMIN', permission: string) {
  if (p.demo || !p.identity.enabled || p.role !== role || !p.identity.roles.includes(role)
    || !p.identity.permissions.includes(permission)) throw new ForbiddenException('无此票务操作权限');
  return p.identity.id;
}
export function paymentResult(value: unknown, p: Payment) {
  const result = record(value);
  if (result.appid !== p.appId || result.mchid !== p.merchantId || result.out_trade_no !== p.tradeNo) {
    throw new ConflictException('支付主体或订单不一致');
  }
  if (result.trade_state === 'SUCCESS') {
    const amount = record(result.amount);
    if (amount.total !== p.amountFen || amount.currency !== 'CNY'
      || record(result.payer).openid !== p.openid || typeof result.transaction_id !== 'string'
      || !result.transaction_id || !Number.isFinite(Date.parse(String(result.success_time)))) {
      throw new ConflictException('到账金额、付款人或收款凭证不一致');
    }
  }
  return result;
}
