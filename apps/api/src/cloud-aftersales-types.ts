import type { CloudTicket } from './cloud-ticket-types.js';

export const rebookingRule = 'REBOOK-NEW-PURCHASE-20261119-v1';
export const rebookingNotice = '暂行：同线路同区间，全部剩余票一起改签；先付新票，再按原票退票规则退款。';
export const careRule = 'BUS-INCIDENT-AGREEMENT-20261119-v1';
export const careNotice = '暂行：本人同意后原路退款；继续服务保留车票，终止服务在退款成功后作废剩余票。';
export interface CloudRebooking {
  id: string;
  ownerId: string;
  sourceOrderId: string;
  targetOrderId: string;
  refundId: string;
  ruleVersion: string;
  createdAt: string;
  newFareFen: number;
  refundFen: number;
  feeFen: number;
  quoteToken: string;
  requestKey: string;
  payloadHash: string;
  state: string;
}
export interface CloudIncident {
  id: string;
  tripId: string;
  orderIds: string[];
  actorId: string;
  reason: string;
  evidence: string;
  createdAt: string;
}
export interface CloudCare {
  id: string;
  ownerId: string;
  orderId: string;
  incidentId: string;
  proposedBy: string;
  requestKey: string;
  payloadHash: string;
  mode: 'CONTINUE' | 'TERMINATE';
  state: 'PROPOSED' | 'ACCEPTED' | 'REJECTED' | 'PROCESSING' | 'SUCCEEDED';
  version: number;
  amountFen: number;
  reason: string;
  evidence: string;
  createdAt: string;
  updatedAt: string;
  ruleVersion: string;
  refundId?: string;
  lines: { ticketId: string; amountFen: number; baselineFen: number; previousState: CloudTicket['state'] }[];
  events: { actor_id: string; action: string; created_at: string }[];
}
