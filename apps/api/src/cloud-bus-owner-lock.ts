import type { SqlExecutor } from './database.service.js';
import type { CloudOrder } from './cloud-bus-order-types.js';
import { openTraveller } from './traveller-crypto.js';

async function hasActiveBusiness(tx: SqlExecutor, appid: string, owner: string, current?: CloudOrder) {
  // The money transaction saves its order snapshot after its callbacks finish.
  const exclude = current ? ' AND id<>$3' : '';
  const args = current ? [appid, owner, current.id] : [appid, owner];
  if (current?.aftersalesHold) return true;
  if (current?.status === 'REVIEW' || current?.status === 'SUBMITTED') return true;
  const pending = await tx.query(
    `SELECT 1 FROM cloud_bus_orders WHERE appid=$1 AND owner_id=$2
      AND state IN ('SUBMITTED','REVIEW')${exclude} LIMIT 1`, args,
  );
  if (pending.rows.length) return true;

  const paid = await tx.query<{ id: string; body: string }>(
    `SELECT o.id,o.body FROM cloud_bus_orders o WHERE o.appid=$1 AND o.owner_id=$2 AND o.state='PAID'
      AND EXISTS (SELECT 1 FROM cloud_bus_reservations r WHERE r.appid=o.appid AND r.order_id=o.id
        AND r.state='SOLD' AND r.seats>0) ORDER BY o.created_ms DESC`,
    [appid, owner],
  );
  for (const row of paid.rows) {
    const order = current?.id === row.id ? current : openTraveller(row.body,
      JSON.stringify(['bus-order-v1', appid, owner, row.id, 'PAID'])) as CloudOrder;
    if (order.aftersalesHold) return true;
    const arrival = Date.parse(order.selection.arrivalAt);
    if (!Number.isFinite(arrival) || Date.now() < arrival) return true;
  }
  // Ticket tables may be installed later than plain reservation tables.
  const hasPaidHistory = paid.rows.length || (await tx.query(
    "SELECT 1 FROM cloud_bus_orders WHERE appid=$1 AND owner_id=$2 AND state='PAID' LIMIT 1",
    [appid, owner],
  )).rows.length;
  if (!hasPaidHistory) return false;
  const refunds = await tx.query(
    `SELECT 1 FROM cloud_bus_refunds WHERE appid=$1 AND owner_id=$2
      AND state IN ('PENDING','COORDINATION','APPROVED','PROCESSING','REVIEW') LIMIT 1`,
    [appid, owner],
  );
  return refunds.rows.length > 0;
}

// All callers hold the owner lock. Historical orders and SOLD records remain intact.
export async function refreshBusOwnerLock(tx: SqlExecutor, appid: string, owner: string, current?: CloudOrder) {
  const locked = await hasActiveBusiness(tx, appid, owner, current);
  await tx.query(
    'UPDATE cloud_traveller_locks SET self_locked=$1 WHERE appid=$2 AND owner_id=$3', [locked ? 1 : 0, appid, owner],
  );
  return locked;
}

export async function checkStoredOwnerLock(tx: SqlExecutor, appid: string, owner: string, locked: boolean) {
  if (process.env.BUS_ORDER_STORE !== 'mysql') return locked;
  if (!locked) {
    // Also cover late-payment reviews created by earlier releases after their seats were released.
    const review = await tx.query(
      "SELECT 1 FROM cloud_bus_orders WHERE appid=$1 AND owner_id=$2 AND state='REVIEW' LIMIT 1", [appid, owner],
    );
    if (!review.rows.length) return false;
  }
  const history = await tx.query(
    'SELECT 1 FROM cloud_bus_orders WHERE appid=$1 AND owner_id=$2 LIMIT 1', [appid, owner],
  );
  return history.rows.length ? refreshBusOwnerLock(tx, appid, owner) : locked;
}
