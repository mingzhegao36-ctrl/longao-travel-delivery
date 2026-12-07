import { BadRequestException } from '@nestjs/common';
import type { RefundIntent } from './refund-gateway.js';

export const RULE = 'BUS-INCIDENT-AGREEMENT-20261119-v1';
export const notice = '暂行：上车站发车后，客服依据已登记运行异常提出方案，本人同意后由财务执行原路退款。'
  + '继续服务可协商退还部分剩余实付，保持座位及原票；终止本单剩余服务退还全部剩余实付，成功后作废放座，原核销保留。'
  + '未到账不标完成；额外赔付、跨商家接驳费用另行协调。';

export interface Care {
  id: string;
  ownerId: string;
  orderId: string;
  incidentId: string;
  mode: 'CONTINUE' | 'TERMINATE';
  state: 'PROPOSED' | 'ACCEPTED' | 'REJECTED' | 'PROCESSING' | 'SUCCEEDED';
  version: number;
  amountFen: number;
  reason: string;
  evidence: string;
  proposedBy: string;
  createdAt: string;
  updatedAt: string;
  ruleVersion: string;
  lines: { ticketId: string; amountFen: number; baselineFen: number }[];
  intents: RefundIntent[];
  lastError?: string;
}

export function obj(v: unknown) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    throw new BadRequestException('表单无效');
  }
  return v as Record<string, unknown>;
}

export function text(v: unknown, label: string, max = 300) {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max || /[\x00-\x1f\x7f]/.test(v)) {
    throw new BadRequestException(label + '无效');
  }
  return v.trim();
}

export function careView(r: Care) {
  const { ownerId, intents, evidence, lastError, ...out } = r;
  return {
    ...out,
    notice,
    modeLabel: r.mode === 'CONTINUE' ? '继续服务并退还部分票款' : '终止剩余服务并退还余款',
    localSimulation: true,
    lastError: lastError ? '原路退款结果待核对，请恢复原处理记录' : undefined,
  };
}
