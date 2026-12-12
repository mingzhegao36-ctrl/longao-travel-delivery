import type { CloudOrder } from './cloud-bus-orders.service.js';
import type { SqlExecutor } from './database.service.js';
import type { WechatPayClient } from './wechat-pay-client.js';

export interface Payment {
  orderId: string;
  tradeNo: string;
  appId: string;
  merchantId: string;
  openid: string;
  amountFen: number;
  state: 'SENDING' | 'READY' | 'UNKNOWN' | 'PAID' | 'CLOSING' | 'CLOSED' | 'REVIEW';
  reviewReason?: CloudOrder['paymentReview'];
  paidAt?: string;
  lastCloseAttemptAt?: number;
  firstMissingAfterDeadlineAt?: number;
  unticketedRefundId?: string;
  closeReason?: 'CANCEL' | 'EXPIRE';
  transactionId?: string;
  parameters?: Awaited<ReturnType<WechatPayClient['prepay']>>;
}
export interface CloudTicket {
  id: string;
  orderId: string;
  passengerId: string;
  name: string;
  ticketType: string;
  unitFareFen: number;
  eligibleCompanion: boolean;
  manualIdentityRequired?: true;
  token: string;
  state: 'ISSUED' | 'REFUND_PENDING' | 'REFUNDED' | 'CHECKED_IN' | 'CARE_PENDING';
  careRefundedFen?: number;
  issuedAt: string;
  checkedAt?: string | null;
}
export interface RefundLine {
  ticketId: string;
  nameMasked: string;
  paidFen: number;
  feeFen: number;
  refundFen: number;
  rate: number;
  appliedAt: string;
}
export interface CloudRefund {
  feePolicy?: 'ADMIN_FULL' | 'ADMIN_CUSTOM';
  kind?: 'UNTICKETED_PAYMENT' | 'TRIP_SUSPENSION' | 'SUSPENSION_FEE_RETURN' | 'ADMIN_FEE_RETURN' | 'REBOOKING' | 'JOURNEY_CARE';
  externalNumber?: string;
  externalSettledAt?: string;
  sourceRefundId?: string;
  rebookingTargetId?: string;
  careId?: string;
  id: string;
  orderId: string;
  ownerId: string;
  requestKey: string;
  payloadHash: string;
  version: number;
  state: 'PENDING' | 'COORDINATION' | 'APPROVED' | 'PROCESSING' | 'SUCCEEDED' | 'REJECTED' | 'WITHDRAWN' | 'REVIEW';
  lines: RefundLine[];
  amountFen: number;
  feeFen: number;
  reason: string;
  createdAt: string;
  reviewedBy?: string;
  reviewReason?: string;
  requestedBy?: string;
  reviewHash?: string;
  executedBy?: string;
  providerAcceptedAt?: string;
  providerState?: 'PROCESSING' | 'CLOSED' | 'ABNORMAL' | 'SUCCESS';
  closedAt?: string;
  closedAttempts?: {
    number: string;
    refundId: string;
    providerAcceptedAt?: string;
    closedAt: string;
    replacedAt: string;
    actor: string;
    reason: string;
  }[];
  withdrawnLines?: (RefundLine & { withdrawnAt: string })[];
  withdrawals?: {
    key: string;
    hash: string;
    version: number;
    ticketIds: string[];
    withdrawnAt: string;
  }[];
  lastSubmittedAt?: number;
  missingAt?: number;
  notifyUrl?: string;
  selfService?: boolean;
  manualReviewReason?: string;
  executionPolicy?: 'OWNER_WEB_CONFIRMED_V1' | 'SELF_SERVICE_V1';
  executionException?: {
    policy: 'TEST_SINGLE_OPERATOR_V1';
    environmentId: string;
    actorId: string;
    appliedAt: string;
  };
  refundId?: string;
  mode: 'WECHAT_PAY';
}
export interface MoneyContext {
  tripSuspended?: boolean;
  tx: SqlExecutor;
  appid: string;
  order: CloudOrder;
}
