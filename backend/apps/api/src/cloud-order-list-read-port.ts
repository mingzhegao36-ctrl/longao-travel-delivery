import type { Principal } from './access.js';
import { scopeSql } from './admin-business-policy.js';
import { fail, text, uuid } from './admin-http.js';
import { lookupOrderId } from './admin-orders-search.js';
import type { StoredOrderSnapshot } from './cloud-ticket-store.js';
import type { SqlExecutor } from './database.service.js';

export type OrderListRow = StoredOrderSnapshot & { id: string };
export type OrderListReader = ReturnType<typeof orderListReader>;

export function orderListReader(db: SqlExecutor, appid: string, principal: Principal, filters: Record<string, unknown>, exactId?: string) {
  const params: unknown[] = [appid];
  const clauses = ['o.appid=$1', scopeSql(principal, ['admin.orders.read'], params)];
  function add(column: string, value: unknown) {
    params.push(value);
    clauses.push(column + '$' + params.length);
  }
  if (filters.id) add('o.id=', lookupOrderId(filters.id));
  if (exactId) add('o.id=', exactId);
  if (filters.tripId) add('o.trip_id=', uuid(filters.tripId));
  if (filters.cursor) add('o.id>', uuid(filters.cursor));
  if (filters.state) {
    const state = text(filters.state);
    if (!['SUBMITTED', 'PAID', 'CANCELLED', 'EXPIRED', 'REVIEW'].includes(state)) fail(400, 'INVALID_REQUEST');
    if (state === 'REVIEW') {
      clauses.push(`(o.state='REVIEW' OR EXISTS (SELECT 1 FROM cloud_bus_payments p
        WHERE p.appid=o.appid AND p.order_id=o.id AND p.state='REVIEW'))`);
    } else {
      add('o.state=', state);
    }
  }
  if (filters.date) {
    const date = text(filters.date, 10, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) fail(400, 'INVALID_REQUEST');
    const start = Date.parse(date + 'T00:00:00+08:00');
    add('o.created_ms>=', start);
    add('o.created_ms<', start + 86400000);
  }
  const from = ' FROM cloud_bus_orders o WHERE ' + clauses.join(' AND ');
  const batchSize = 200;
  async function read<T>(columns: string, limit: number, after?: string) {
    const cursor = after ? ' AND o.id>$' + (params.length + 1) : '';
    return (await db.query<T>('SELECT ' + columns + from + cursor + ' ORDER BY o.id LIMIT ' + limit,
      after ? [...params, after] : params)).rows;
  }
  return {
    batchSize,
    ids: () => read<{ id: string }>('o.id', 31),
    snapshots: (after?: string) => read<OrderListRow>('o.id,o.body,o.owner_id,o.state,o.deadline_ms', batchSize, after),
    hasAfter: async (after: string) => (await read<{ id: string }>('o.id', 1, after)).length > 0,
  };
}
