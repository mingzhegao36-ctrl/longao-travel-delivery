import { merchantReference, tradeNumber, uuidNumber } from './cloud-order-numbers.js';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { SqlExecutor } from './database.service.js';
import { partnerKinds, ruleKinds, type Partner } from './bus-partners.js';

const ticketLabels: Record<string, string> = {
  ISSUED: '已出票',
  CHECKED_IN: '已核销',
  REFUND_PENDING: '退票处理中',
  CARE_PENDING: '售后处理中',
  REFUNDED: '已退票',
};

// Ordered conditions are shared by filtering, displayed balances and locked registration.
const states = [
  ['无佣金', 'settled_fen=0 AND commission_fen=0 AND original_commission_fen=0'],
  ['售后处理中', "ticket_state IN ('REFUND_PENDING','CARE_PENDING')"],
  ['待冲回', 'settled_fen>recovered_fen+commission_fen'],
  ['已冲回', 'recovered_fen>0 AND settled_fen=recovered_fen+commission_fen'],
  ['已结算', 'settled_fen>0'],
  ['已作废', "ticket_state='REFUNDED'"],
  ['无佣金', 'commission_fen=0'],
  ['待结算', "ticket_state='CHECKED_IN'"],
] as const;
const statusSql = 'CASE ' + states.map(([label, condition]) => "WHEN " + condition + " THEN '" + label + "'")
  .join(' ') + " ELSE '待核销' END";
const statuses = [...new Set(['未出票', '待核销', ...states.map(([label]) => label)])];

interface Line {
  status: string;
  ticket_id: string;
  order_id: string;
  ticket_state: string;
  original_commission_fen: number;
  commission_fen: number;
  settled_fen: number;
  recovered_fen: number;
  paid_fen: number;
  version: number;
}

function balance(t: Line) {
  if (t.status === '待冲回') {
    return { action: 'recover', amount: t.settled_fen - t.recovered_fen - t.commission_fen };
  }
  if (t.status === '待结算') return { action: 'settle', amount: t.commission_fen };
  return {};
}

export async function register(tx: SqlExecutor, appid: string, input: Record<string, unknown>) {
  if (typeof input.id !== 'string') throw new BadRequestException('请选择车票');
  const t = (await tx.query<Line>(
    `SELECT *,${statusSql} AS status FROM bus_partner_tickets WHERE appid=$1 AND ticket_id=$2 FOR UPDATE`, [appid, input.id],
  )).rows[0];
  if (!t || t.version !== input.version) throw new ConflictException('车票已更新，请刷新核对');
  const item = balance(t);
  if (!item.action || item.action !== input.action || item.amount !== input.amount) {
    throw new ConflictException('状态或金额不符，请刷新核对');
  }
  const column = item.action === 'settle' ? 'settled_fen' : 'recovered_fen';
  await tx.query(
    `UPDATE bus_partner_tickets SET ${column}=${column}+$1,version=version+1 WHERE appid=$2 AND ticket_id=$3`,
    [item.amount, appid, t.ticket_id],
  );
  return t.ticket_id;
}

export async function ledger(tx: SqlExecutor, appid: string, partner: string, page: number,
  status = '', orderNo = '') {
  if (typeof partner !== 'string' || partner.length > 36 || typeof status !== 'string'
    || (status && !statuses.includes(status)) || typeof orderNo !== 'string' || orderNo.length > 64) {
    throw new BadRequestException('筛选条件无效');
  }
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) throw new BadRequestException('页码无效');
  const partners = (await tx.query<Partner>(
    'SELECT * FROM bus_partners WHERE appid=$1 ORDER BY created_ms DESC,id', [appid],
  )).rows;
  const totals = (await tx.query(
    `SELECT o.partner_id, COUNT(DISTINCT o.order_id) orders_count,
       SUM(t.paid_fen) paid, SUM(t.settled_fen-t.recovered_fen) net,
       SUM(IF(t.ticket_state='ISSUED',t.commission_fen,0)) waiting,
       SUM(IF(t.ticket_state='CHECKED_IN' AND t.settled_fen=0,t.commission_fen,0)) pending,
       SUM(IF(t.ticket_state IN ('REFUNDED','CHECKED_IN'),
         GREATEST(0,CAST(t.settled_fen AS SIGNED)-CAST(t.recovered_fen AS SIGNED)-CAST(t.commission_fen AS SIGNED)),0)) recovery
     FROM bus_partner_orders o LEFT JOIN bus_partner_tickets t ON o.appid=t.appid AND o.order_id=t.order_id
     WHERE o.appid=$1 GROUP BY o.partner_id`, [appid],
  )).rows;
  const values = [appid];
  const clauses = ['o.appid=$1'];
  if (partner === 'natural') clauses.push('o.partner_id IS NULL');
  else if (partner) clauses.push('o.partner_id=$' + values.push(partner));
  if (orderNo.trim()) {
    const number = merchantReference(orderNo.trim());
    if (number) clauses.push('o.order_id=$' + values.push(uuidNumber(number)));
    else clauses.push('o.order_no=$' + values.push(orderNo.trim()));
  }
  if (status) {
    const scoped = 'SELECT 1 FROM bus_partner_tickets t WHERE t.appid=o.appid AND t.order_id=o.order_id';
    clauses.push(status === '未出票' ? `NOT EXISTS (${scoped})`
      : `EXISTS (${scoped} AND ${statusSql}=$${values.push(status)})`);
  }
  const from = 'FROM bus_partner_orders o WHERE ' + clauses.join(' AND ');
  const count = await tx.query<{ n: number }>(`SELECT COUNT(*) AS n ${from}`, values);
  const matched = Number(count.rows[0].n);
  const orders = (await tx.query<{ order_id: string }>(
    `SELECT o.* ${from} ORDER BY o.created_ms DESC,o.order_id DESC LIMIT 30 OFFSET ${(page - 1) * 30}`,
    values,
  )).rows;
  const more = matched > page * 30;
  const ids = orders.map(o => o.order_id);
  const tickets = ids.length ? (await tx.query<Line>(
    `SELECT *,${statusSql} AS status FROM bus_partner_tickets WHERE appid=$1 AND order_id IN (${ids.map((_, i) => '$' + (i + 2))})
     ORDER BY ticket_id`, [appid, ...ids],
  )).rows : [];
  return {
    partners, partnerKinds, ruleKinds, more, totals, matched, statuses,
    orders: orders.map(o => ({
      ...o,
      order_no: tradeNumber(o.order_id),
      tickets: tickets.filter(t => t.order_id === o.order_id).map(t => ({
        ...t, ticketLabel: ticketLabels[t.ticket_state], ...balance(t),
      })),
    })),
  };
}
