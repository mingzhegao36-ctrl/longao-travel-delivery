import { ConflictException } from '@nestjs/common';
import type { Payment } from './cloud-ticket-types.js';
import type { SqlExecutor } from './database.service.js';
import { openTraveller } from './traveller-crypto.js';

export function tradeNumber(id: string) {
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new ConflictException('订单编号无效');
  return id.replaceAll('-', '');
}

export function uuidNumber(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) throw new ConflictException('商户单号无效');
  return value.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

export function merchantReference(value: string) {
  const match = /^(?:LA)?([a-f0-9]{32})$/i.exec(value);
  return match?.[1].toLowerCase();
}

export function receiptNumber(id: string, payment?: Payment) {
  if (!payment?.transactionId || !payment.paidAt || payment.state !== 'PAID') return undefined;
  if (payment.orderId !== id || payment.tradeNo !== tradeNumber(id)) {
    throw new ConflictException('支付回执与商户订单号不一致');
  }
  return payment.transactionId;
}

// Call only with the IDs from an already authorized page or owner lookup.
export async function paymentNumbers(tx: SqlExecutor, appid: string, ids: string[]) {
  const result = new Map<string, string>();
  if (!ids.length || process.env.CLOUD_TICKETING_ENABLED !== 'true') return result;
  const rows = await tx.query<{ order_id: string; body: string }>(
    `SELECT order_id,body FROM cloud_bus_payments
     WHERE appid=$1 AND state='PAID' AND order_id IN (${ids.map((_, i) => '$' + (i + 2))})`,
    [appid, ...ids],
  );
  for (const row of rows.rows) {
    const aad = JSON.stringify(['cloud-money-v1', 'payment', appid, row.order_id]);
    const payment = openTraveller(row.body, aad) as Payment;
    const number = receiptNumber(row.order_id, payment);
    if (number) result.set(row.order_id, number);
  }
  return result;
}
