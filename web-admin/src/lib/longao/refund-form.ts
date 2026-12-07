import type { Refund, RefundDetail } from './types';

export function customRefundFen(text: string, maxFen: number): number | undefined {
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return undefined;
  const [yuan, fraction = ''] = text.split('.');
  const fen = Number(yuan + fraction.padEnd(2, '0'));
  return Number.isSafeInteger(fen) && fen >= 1 && fen <= maxFen ? fen : undefined;
}

export function adminRefundLabel(policy: Refund['feePolicy'] | 'STANDARD') {
  if (policy === 'ADMIN_CUSTOM') return '管理员自定义金额退款';
  if (policy === 'ADMIN_FULL') return '管理员免手续费全额退款';
  return '';
}

export function executionAction(value?: RefundDetail) {
  if (!value?.canExecute || !['OWNER_CONFIRMED', 'INDEPENDENT'].includes(value.executionMode || '')) return null;
  if (value.refund.state === 'APPROVED') return 'execute';
  if (value.refund.state === 'REVIEW' && value.refund.providerState === 'CLOSED') return 'replace-closed';
  if (value.refund.state === 'PROCESSING' && value.refund.missingAt) return 'resume';
  return null;
}
export function reasonError(value: string) {
  if (!value.trim()) return '请填写处理原因';
  if (value.length > 200) return '处理原因不能超过200字';
  if (Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
    return '处理原因不能包含换行或控制字符';
  }
  return '';
}
