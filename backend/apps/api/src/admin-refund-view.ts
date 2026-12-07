import type { CloudRefund } from './cloud-ticket-types.js';

export function adminRefundView(r: CloudRefund) {
  return {
    id: r.id, orderId: r.orderId, state: r.state, version: r.version, amountFen: r.amountFen,
    feeFen: r.feeFen, lines: r.lines, reason: r.reason, createdAt: r.createdAt,
    manualReviewReason: r.manualReviewReason,
    requestedBy: r.requestedBy, reviewedBy: r.reviewedBy, reviewReason: r.reviewReason,
    executedBy: r.executedBy,
    missingAt: r.missingAt,
    kind: r.kind,
    feePolicy: r.feePolicy,
    providerState: r.providerState,
    replacedAttempts: r.closedAttempts?.map(a => ({
      closedAt: a.closedAt, replacedAt: a.replacedAt, actor: a.actor, reason: a.reason,
    })),
    executionPolicy: r.executionPolicy,
  };
}
