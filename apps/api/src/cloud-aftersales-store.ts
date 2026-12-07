import { BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { CloudTicketStore } from './cloud-ticket-store.js';
import type { MoneyContext } from './cloud-ticket-types.js';
import type { CloudCare, CloudRebooking } from './cloud-aftersales-types.js';
import { textField } from './cloud-money-validation.js';

export function aftersalesEnabled() {
  return process.env.CLOUD_BUS_AFTERSALES_ENABLED === 'true';
}
export function requireAftersales(store: CloudTicketStore) {
  if (!aftersalesEnabled() || !store.enabled()) throw new ServiceUnavailableException('云端改签与异常售后尚未开放');
}
export function aftersalesKey(value: unknown) {
  const key = textField(value, 80);
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(key)) throw new BadRequestException('请求标识无效');
  return key;
}
export async function careRecord(store: CloudTicketStore, ctx: MoneyContext, id: string) {
  const row = (await ctx.tx.query<{ body: string }>(
    'SELECT body FROM cloud_bus_care WHERE appid=$1 AND order_id=$2 AND id=$3',
    [ctx.appid, ctx.order.id, id],
  )).rows[0];
  if (!row) throw new NotFoundException('售后方案不存在');
  return store.open<CloudCare>('care', ctx.appid, id, row.body);
}
export async function saveCare(store: CloudTicketStore, ctx: MoneyContext, r: CloudCare, actor: string, action: string) {
  ctx.order.aftersalesHold = ['PROPOSED', 'ACCEPTED', 'PROCESSING'].includes(r.state);
  r.version += 1;
  r.updatedAt = new Date().toISOString();
  r.events.push({ actor_id: actor, action, created_at: r.updatedAt });
  await ctx.tx.query(`INSERT INTO cloud_bus_care
    (appid,id,owner_id,order_id,incident_id,actor_id,request_key,payload_hash,state,version,updated_ms,body)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
    ON DUPLICATE KEY UPDATE state=$9,version=$10,updated_ms=$11,body=$12`,
  [ctx.appid, r.id, r.ownerId, r.orderId, r.incidentId, r.proposedBy, r.requestKey, r.payloadHash,
    r.state, r.version, Date.now(), store.seal('care', ctx.appid, r.id, r)]);
  if (ctx.order.aftersalesHold) {
    await ctx.tx.query('UPDATE cloud_traveller_locks SET self_locked=1 WHERE appid=$1 AND owner_id=$2',
      [ctx.appid, ctx.order.ownerId]);
  } else {
    await store.unlockOwner(ctx);
  }
  await store.event(ctx, actor, 'CARE_' + action);
}
export async function saveRebooking(store: CloudTicketStore, ctx: MoneyContext, r: CloudRebooking) {
  await ctx.tx.query(`INSERT INTO cloud_bus_rebookings
    (appid,id,owner_id,source_order_id,target_order_id,refund_id,request_key,payload_hash,state,updated_ms,body)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON DUPLICATE KEY UPDATE state=$9,updated_ms=$10,body=$11`,
  [ctx.appid, r.id, r.ownerId, r.sourceOrderId, r.targetOrderId, r.refundId, r.requestKey,
    r.payloadHash, r.state, Date.now(), store.seal('rebooking', ctx.appid, r.id, r)]);
}
