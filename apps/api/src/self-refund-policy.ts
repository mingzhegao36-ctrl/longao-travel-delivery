export const selfRefundActor = 'system:self-refund';
export const selfRefundPolicy = 'SELF_SERVICE_V1';

export function selfRefundEnabled() {
  return (process.env.BUS_SELF_REFUND_MODE ?? 'automatic') === 'automatic';
}

export function isSelfRefundReview(r: { executionPolicy?: string; reviewedBy?: string }) {
  return r.executionPolicy === selfRefundPolicy && r.reviewedBy === selfRefundActor;
}
