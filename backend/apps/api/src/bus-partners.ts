import { BadRequestException, ConflictException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { SqlExecutor } from './database.service.js';
import type { CloudOrder } from './cloud-bus-order-types.js';
import type { CloudTicket } from './cloud-ticket-types.js';

import { allowed } from './admin-business-policy.js';
import type { Principal } from './access.js';

export function partnerAccess(p: Principal) {
  return partnerEnabled() && allowed(p, ['admin.orders.read']) && allowed(p, ['admin.refunds.execute']);
}

export const partnerKinds = ['酒店', '餐饮', '旅行社'];
export const ruleKinds = { pct: '按实付比例', flat: '每张固定金额' };
export const partnerEnabled = () => process.env.BUS_PARTNERS_ENABLED === 'true';
export interface Partner {
  id: string;
  name: string;
  kind: string;
  active: number;
  scene: string;
  rule_kind: keyof typeof ruleKinds;
  rule_value: number;
  version: number;
  last_scan_ms: number | null;
}

export function validScene(value: unknown): value is string {
  return typeof value === 'string' && /^pa_[A-Za-z0-9_-]{22}$/.test(value);
}

export async function resolvePartner(tx: SqlExecutor, appid: string, scene: unknown, lock = false) {
  if (!partnerEnabled() || !validScene(scene)) return;
  return (await tx.query<Partner>(
    'SELECT * FROM bus_partners WHERE appid=$1 AND scene=$2' + (lock ? ' FOR UPDATE' : ''),
    [appid, scene],
  )).rows[0];
}

function checkedRule(input: Record<string, unknown>) {
  const kind = input.ruleKind;
  const value = input.ruleValue;
  if ((kind !== 'pct' && kind !== 'flat') || typeof value !== 'number'
    || !Number.isSafeInteger(value) || value < 0 || value > (kind === 'pct' ? 10000 : 99999999)) {
    throw new BadRequestException('返佣比例须在 0 至 100% 之间，固定金额须为非负数，最多两位小数');
  }
  return { kind, value };
}

export async function createPartner(tx: SqlExecutor, appid: string, input: Record<string, unknown>) {
  const name = typeof input.name === 'string' ? input.name.normalize('NFKC').trim() : '';
  const kind = input.kind;
  if (!name || Array.from(name).length > 32 || /[\u0000-\u001f]/.test(name)
    || typeof kind !== 'string' || !partnerKinds.includes(kind)) {
    throw new BadRequestException('请填写 1 至 32 字的代理名称并选择商家类型');
  }
  const rule = checkedRule(input);
  const id = randomUUID();
  const scene = 'pa_' + randomBytes(16).toString('base64url');
  await tx.query(
    `INSERT INTO bus_partners (appid,id,name,kind,scene,rule_kind,rule_value,created_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON DUPLICATE KEY UPDATE id=id`,
    [appid, id, name, kind, scene, rule.kind, rule.value, Date.now()],
  );
  const saved = await resolvePartner(tx, appid, scene, true);
  if (saved?.id !== id) throw new ConflictException('代理名称已存在，请核对后重试');
  return id;
}

export async function updatePartner(tx: SqlExecutor, appid: string, input: Record<string, unknown>) {
  const { id, version, active } = input;
  if (typeof id !== 'string' || !Number.isSafeInteger(version)) throw new BadRequestException('请选择代理');
  const current = (await tx.query<Partner>(
    'SELECT * FROM bus_partners WHERE appid=$1 AND id=$2 FOR UPDATE', [appid, id],
  )).rows[0];
  if (!current || current.version !== version) throw new ConflictException('代理资料已变化，请刷新后再操作');
  if (input.action === 'toggle' && typeof active === 'boolean') {
    await tx.query('UPDATE bus_partners SET active=$1,version=version+1 WHERE appid=$2 AND id=$3',
      [Number(active), appid, id]);
  } else if (input.action === 'rule') {
    const rule = checkedRule(input);
    await tx.query(
      'UPDATE bus_partners SET rule_kind=$1,rule_value=$2,version=version+1 WHERE appid=$3 AND id=$4',
      [rule.kind, rule.value, appid, id],
    );
  } else throw new BadRequestException('请选择有效操作');
  return id;
}

// Called only on the first submission, inside the order and inventory transaction.
export async function attributeOrder(tx: SqlExecutor, appid: string, order: CloudOrder, scene: unknown) {
  if (!partnerEnabled()) return;
  const found = await resolvePartner(tx, appid, scene, true);
  const agent = found?.active ? found : undefined;
  const selection = order.selection;
  await tx.query(
    `INSERT INTO bus_partner_orders
     (appid,order_id,partner_id,partner_name,rule_kind,rule_value,order_no,
      route_name,from_name,to_name,departure_at,created_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [appid, order.id, agent?.id ?? null, agent?.name ?? null, agent?.rule_kind ?? null,
      agent?.rule_value ?? null, order.orderNo, selection.routeName, selection.from.name,
      selection.to.name, selection.departureAt, Date.parse(order.createdAt)],
  );
}

export function commissionFen(kind: string | null, value: number, paid: number) {
  if (kind === 'flat') return Math.min(paid, value);
  if (kind === 'pct') return Math.floor((paid * value + 5000) / 10000);
  return 0;
}

// A ticket exists only after payment. Refunds and check-ins use this same transaction.
export async function projectPartnerTicket(tx: SqlExecutor, appid: string, ticket: CloudTicket) {
  if (!partnerEnabled()) return;
  const snapshot = (await tx.query<Pick<Partner, 'rule_kind' | 'rule_value'>>(
    'SELECT rule_kind,rule_value FROM bus_partner_orders WHERE appid=$1 AND order_id=$2',
    [appid, ticket.orderId],
  )).rows[0];
  if (!snapshot) return;
  const paid = ticket.state === 'REFUNDED' ? 0 : Math.max(0, ticket.unitFareFen - (ticket.careRefundedFen || 0));
  const amount = commissionFen(snapshot.rule_kind, snapshot.rule_value, paid);
  await tx.query(
    `INSERT INTO bus_partner_tickets
     (appid,ticket_id,order_id,ticket_state,paid_fen,commission_fen,original_paid_fen,original_commission_fen)
     VALUES ($1,$2,$3,$4,$5,$6,$5,$6)
     ON DUPLICATE KEY UPDATE ticket_state=$4,paid_fen=$5,commission_fen=$6,version=version+1`,
    [appid, ticket.id, ticket.orderId, ticket.state, paid, amount],
  );
}
