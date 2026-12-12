import { tradeNumber } from './cloud-order-numbers.js';
import type { Principal } from './access.js';
import { scopeSql } from './admin-business-policy.js';
import type { CloudOrder } from './cloud-bus-order-types.js';
import type { CloudTicketStore, StoredOrderSnapshot } from './cloud-ticket-store.js';
import type { DatabaseService, SqlExecutor } from './database.service.js';

export async function readOrderOverviewTotals(
  db: DatabaseService, store: CloudTicketStore, appid: string, principal: Principal,
  safeMetric: (value: unknown) => number,
) {
  const values: unknown[] = [appid];
  const scope = scopeSql(principal, ['admin.orders.read'], values);
  return db.transaction(async tx => {
    let cursor = '';
    let orders = 0;
    let paidFen = 0;
    let refundedFen = 0;
    for (;;) {
      const rows = (await tx.query<StoredOrderSnapshot & { id: string }>(
        `SELECT o.id,o.owner_id,o.body,o.state,o.deadline_ms FROM cloud_bus_orders o
         WHERE o.appid=$1 AND ${scope} AND o.id>$${values.length + 1} ORDER BY o.id LIMIT 500`,
        [...values, cursor],
      )).rows;
      for (const row of rows) {
        const order = store.openOrderSnapshot(appid, row.id, row);
        orders++;
        if (['PAID', 'REFUNDED'].includes(order.paymentStatus)) paidFen = safeMetric(paidFen + safeMetric(order.amountDueFen));
        refundedFen = safeMetric(refundedFen + safeMetric(order.refundedFen ?? 0));
      }
      if (rows.length < 500) break;
      cursor = rows[rows.length - 1]!.id;
    }
    return { orders, paidFen, refundedFen };
  }, true);
}

export function orderView(order: CloudOrder) {
  return {
    id: order.id, orderNo: tradeNumber(order.id), routeName: order.selection.routeName,
    departureAt: order.selection.originDepartureAt, passengerCount: order.passengers.length,
    amountDueFen: order.amountDueFen, refundedFen: order.refundedFen || 0,
    status: order.status, paymentStatus: order.paymentStatus, createdAt: order.createdAt,
  };
}

export async function readOrdersByOwners(tx: SqlExecutor, store: CloudTicketStore, appid: string, ownerIds: string[]) {
  const groups = new Map<string, ReturnType<typeof orderView>[]>();
  if (!ownerIds.length) return groups;
  const slots = ownerIds.map((_, index) => '$' + (index + 2)).join(',');
  const { rows } = await tx.query<StoredOrderSnapshot & { id: string }>(
    `SELECT id,owner_id,body,state,deadline_ms FROM cloud_bus_orders
     WHERE appid=$1 AND owner_id IN (${slots}) ORDER BY created_ms DESC,id DESC`, [appid, ...ownerIds],
  );
  for (const row of rows) {
    const group = groups.get(row.owner_id) ?? [];
    group.push(orderView(store.openOrderSnapshot(appid, row.id, row)));
    groups.set(row.owner_id, group);
  }
  return groups;
}

export async function findOrderOwnerId(tx: SqlExecutor, appid: string, orderId: string) {
  const { rows } = await tx.query<{ owner_id: string }>(
    'SELECT owner_id FROM cloud_bus_orders WHERE appid=$1 AND id=$2', [appid, orderId],
  );
  return rows[0]?.owner_id ?? null;
}

export async function readRefundsByOwner(tx: SqlExecutor, appid: string, ownerId: string) {
  const { rows } = await tx.query<{ id: string; owner_id: string; body: string }>(
    'SELECT id,owner_id,body FROM cloud_bus_refunds WHERE appid=$1 AND owner_id=$2', [appid, ownerId],
  );
  return rows;
}
