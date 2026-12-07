import { BadRequestException, ConflictException } from '@nestjs/common';
import { textField } from './cloud-money-validation.js';
import { CloudTicketStore, digest } from './cloud-ticket-store.js';
import type { CloudRefund, MoneyContext, RefundLine } from './cloud-ticket-types.js';
import { coordinated } from './cloud-refund-claims.js';

export function withdrawalKey(value: unknown) {
  const key = textField(value, 80);
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(key)) throw new BadRequestException('撤回请求标识无效');
  return key;
}

export async function restoreTickets(store: CloudTicketStore, ctx: MoneyContext, r: CloudRefund, selected: RefundLine[]) {
  const tickets = await store.tickets(ctx);
  for (const line of selected) {
    const ticket = tickets.find(t => t.id === line.ticketId);
    if (!ticket || ticket.state !== 'REFUND_PENDING') throw new ConflictException('原票占用不一致');
    ticket.state = 'ISSUED';
    await store.saveTicket(ctx, ticket);
  }
  if (await coordinated(store, ctx)) return;
  const rows = (await ctx.tx.query<{ id: string; body: string }>(
    `SELECT id,body FROM cloud_bus_refunds WHERE appid=$1 AND order_id=$2
     AND state IN ('PENDING','COORDINATION','APPROVED')`, [ctx.appid, r.orderId],
  )).rows;
  const revocable = new Set(rows.flatMap(row => store.open<CloudRefund>('refund', ctx.appid, row.id, row.body)
    .lines.map(line => line.ticketId)));
  const available = tickets.filter(t => t.state !== 'REFUNDED');
  const children = available.filter(t => t.state !== 'REFUND_PENDING' && t.ticketType === 'CHILD_HALF');
  const adults = available.filter(t => t.eligibleCompanion && (t.state !== 'REFUND_PENDING' || revocable.has(t.id)));
  if (children.length > adults.length * 2) throw new ConflictException('恢复儿童票后缺少可协调的陪同成人');
}

export async function withdrawLines(
  store: CloudTicketStore, ctx: MoneyContext, r: CloudRefund, ids: string[], key: string, version: unknown,
) {
  const hash = digest({ refundId: r.id, ids, version });
  const previous = r.withdrawals?.find(change => change.key === key);
  if (previous) {
    if (previous.hash !== hash) throw new ConflictException('撤回请求标识内容冲突');
    return;
  }
  if (r.feePolicy === 'ADMIN_CUSTOM') {
    throw new ConflictException('协商自定义金额申请不支持部分撤回，整笔撤回请使用全部撤回');
  }
  if (r.kind || ctx.tripSuspended || r.version !== version || !['PENDING', 'COORDINATION'].includes(r.state)) {
    throw new ConflictException('当前申请不可部分撤回，请核对退款进度');
  }
  const selected = r.lines.filter(line => ids.includes(line.ticketId));
  if (selected.length !== ids.length || selected.length === r.lines.length) {
    throw new ConflictException('请选择本申请中的部分票券，全部撤回请使用整笔撤回');
  }
  await restoreTickets(store, ctx, r, selected);
  const at = new Date().toISOString();
  r.withdrawnLines = [...(r.withdrawnLines || []), ...selected.map(line => ({ ...line, withdrawnAt: at }))];
  r.lines = r.lines.filter(line => !ids.includes(line.ticketId));
  r.amountFen = r.lines.reduce((sum, line) => sum + line.refundFen, 0);
  r.feeFen = r.lines.reduce((sum, line) => sum + line.feeFen, 0);
  r.state = await coordinated(store, ctx) ? 'PENDING' : 'COORDINATION';
  r.version += 1;
  r.withdrawals = [...(r.withdrawals || []), {
    key, hash, version: r.version, ticketIds: ids, withdrawnAt: at,
  }];
  await store.saveRefund(ctx, r);
  await store.event(ctx, ctx.order.ownerId, 'REFUND_TICKETS_WITHDRAWN');
}
