import { BadRequestException } from '@nestjs/common';
import { CloudTicketStore } from './cloud-ticket-store.js';
import type { CloudRefund, MoneyContext } from './cloud-ticket-types.js';
import { refundView } from './cloud-refund-attempts.js';

export async function orderRefundPage(store: CloudTicketStore, ctx: MoneyContext, cursor?: string) {
  const params: unknown[] = [ctx.appid, ctx.order.id, ctx.order.ownerId];
  let after = '';
  if (cursor) {
    const parts = /^(\d{1,16}):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(cursor);
    if (!parts || !Number.isSafeInteger(Number(parts[1]))) throw new BadRequestException('退款分页位置无效');
    params.push(Number(parts[1]), parts[2]);
    after = ' AND (updated_ms < $4 OR (updated_ms=$4 AND id < $5))';
  }
  const rows = (await ctx.tx.query<{ id: string; body: string; updated_ms: number }>(
    `SELECT id,body,updated_ms FROM cloud_bus_refunds
     WHERE appid=$1 AND order_id=$2 AND owner_id=$3` + after + ' ORDER BY updated_ms DESC,id DESC LIMIT 31',
    params,
  )).rows;
  const page = rows.slice(0, 30);
  return {
    refunds: page.map(row => refundView(store.open<CloudRefund>('refund', ctx.appid, row.id, row.body))),
    nextCursor: rows.length > 30 ? String(page[29].updated_ms) + ':' + page[29].id : null,
  };
}
