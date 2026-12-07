import { CloudTicketStore } from './cloud-ticket-store.js';
import type { MoneyContext, Payment } from './cloud-ticket-types.js';
import type { CloudOrder } from './cloud-bus-order-types.js';

// WeChat enforces a one-minute minimum from receipt. Reserve the 10-second
// request timeout plus 5 seconds for transport and clock differences.
export const minimumPrepayWindowMs = 75000;
export const paymentCheckIntervalMs = 60000;

export async function finishUnpaidOrder(
  store: CloudTicketStore,
  ctx: MoneyContext,
  p: Payment | undefined,
  reason: 'CANCEL' | 'EXPIRE',
  evidence: NonNullable<CloudOrder['closeEvidence']>,
  actor = ctx.order.ownerId,
) {
  const o = ctx.order;
  if (o.status !== 'SUBMITTED' || p?.transactionId) return;
  await store.reservations(ctx, 'HELD', o.reservation.seats);
  o.status = reason === 'CANCEL' ? 'CANCELLED' : 'EXPIRED';
  o.paymentStatus = 'CLOSED';
  o.inventoryStatus = 'RELEASED';
  o.closeReason = reason;
  o.closeEvidence = evidence;
  delete o.paymentReview;
  await ctx.tx.query(
    "UPDATE cloud_bus_reservations SET state='RELEASED' WHERE appid=$1 AND order_id=$2",
    [ctx.appid, o.id],
  );
  if (p) {
    p.state = 'CLOSED';
    delete p.parameters;
    delete p.reviewReason;
    await store.savePayment(ctx, p);
  }
  await store.unlockOwner(ctx);
  await store.event(ctx, actor, 'TRUSTED_CLOSE_RELEASED');
}
