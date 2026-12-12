import { CloudTicketStore, tradeNumber } from './cloud-ticket-store.js';
import type { CloudRefund, Payment } from './cloud-ticket-types.js';
import type { DatabaseService } from './database.service.js';
import { attemptNumber } from './cloud-refund-attempts.js';
import { beijingDay, type BillEntry, type LocalEntry } from './wechat-trade-bill.js';

function dayOf(value?: string | number) {
  if (value === undefined) return undefined;
  const time = typeof value === 'string' ? Date.parse(value) : value;
  if (!Number.isFinite(time)) throw Error('本地凭证时间异常');
  return beijingDay(time);
}

export async function readTicketLedger(
  db: DatabaseService, store: CloudTicketStore, appid: string, merchant: string, day: string, bill: BillEntry[],
) {
  const included = new Set(bill.map(r => r.kind + ':' + r.key));
  const items: LocalEntry[] = [];
  function keep(item: LocalEntry) {
    if (!Number.isSafeInteger(item.amountFen) || item.amountFen <= 0) throw Error('本地票款或退款申请金额异常');
    const possible = item.earliestDay && item.earliestDay <= day && (!item.latestDay || item.latestDay >= day);
    if (item.day === day || (!item.day && possible) || included.has(item.kind + ':' + item.key)) items.push(item);
  }
  type Row = { id: string; body: string; order_id: string; payment: string | null; updated_ms: number };
  return db.transaction(async tx => {
    for (const kind of ['PAYMENT', 'REFUND'] as const) {
      let cursor = '';
      while (true) {
        const sql = kind === 'PAYMENT'
          ? `SELECT order_id AS id,order_id,body,NULL AS payment,updated_ms FROM cloud_bus_payments
             WHERE appid=$1 AND order_id>$2 ORDER BY order_id LIMIT 250`
          : `SELECT r.id,r.order_id,r.body,p.body AS payment,r.updated_ms FROM cloud_bus_refunds r
             LEFT JOIN cloud_bus_payments p ON r.appid=p.appid AND r.order_id=p.order_id
             WHERE r.appid=$1 AND r.id>$2 ORDER BY r.id LIMIT 250`;
        const rows = (await tx.query<Row>(sql, [appid, cursor])).rows;
        for (const row of rows) {
          if (kind === 'REFUND' && !row.payment) throw Error('云退款缺少所属原收款记录');
          const p = store.open<Payment>('payment', appid, row.order_id, row.payment || row.body);
          if (p.orderId !== row.order_id || p.appId !== appid || p.tradeNo !== tradeNumber(row.order_id)) {
            throw Error('原收款主体或订单关系不符');
          }
          if (p.merchantId !== merchant) continue;
          const base = { tradeNo: p.tradeNo, transactionId: p.transactionId || '', currency: 'CNY' };
          if (kind === 'PAYMENT') {
            keep({
              ...base, kind, key: p.tradeNo, providerId: p.transactionId || '', amountFen: p.amountFen,
              verified: !!p.paidAt && !!p.transactionId, day: dayOf(p.paidAt),
            });
            continue;
          }
          const r = store.open<CloudRefund>('refund', appid, row.id, row.body);
          if (r.id !== row.id || r.orderId !== p.orderId) throw Error('退款与原收款关联不符');
          if (!r.amountFen) continue;
          let earliest = dayOf(r.createdAt);
          for (const attempt of r.closedAttempts || []) {
            keep({
              ...base, kind, key: attempt.number, providerId: attempt.refundId, amountFen: r.amountFen,
              verified: !!attempt.refundId, day: dayOf(attempt.providerAcceptedAt),
              earliestDay: earliest, latestDay: dayOf(attempt.closedAt),
            });
            earliest = dayOf(attempt.replacedAt);
          }
          const key = attemptNumber(r);
          if (!r.executedBy && !r.refundId && !included.has(kind + ':' + key)) continue;
          keep({
            ...base, kind, key, providerId: r.refundId || '', amountFen: r.amountFen,
            verified: !!r.refundId, day: dayOf(r.externalSettledAt || r.providerAcceptedAt), earliestDay: earliest,
            latestDay: r.refundId ? dayOf(Number(row.updated_ms)) : undefined,
          });
        }
        if (rows.length < 250) break;
        cursor = rows[rows.length - 1].id;
      }
    }
    return items;
  }, true);
}
