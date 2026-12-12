import { projectPartnerTicket } from './bus-partners.js';
import { ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { CloudCatalogService } from './cloud-catalog.service.js';
import { CloudTravellersService } from './cloud-travellers.service.js';
import { DatabaseService, type SqlExecutor } from './database.service.js';
import { openTraveller, sealTraveller } from './traveller-crypto.js';
import { maskedTraveller } from './travellers.service.js';
import type { CloudOrder } from './cloud-bus-orders.service.js';
import { cloudCheckinSchema, cloudTicketSchema } from './cloud-ticket-schema.js';
import { passengerSuspension } from './bus-order-summary.js';
import { refreshBusOwnerLock } from './cloud-bus-owner-lock.js';
import type { CloudRefund, CloudTicket, MoneyContext, Payment } from './cloud-ticket-types.js';

export const CLOUD_TICKET_PREFIX = 'LONGAO:CLOUD:TICKET:1:';
export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function tradeNumber(id: string) {
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new ConflictException('订单编号无效');
  return id.replaceAll('-', '');
}
export function uuidNumber(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{32}$/.test(value)) throw new ConflictException('商户单号无效');
  return value.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

export interface StoredOrderSnapshot {
  owner_id: string;
  body: string;
  state: string;
  deadline_ms: number;
}

@Injectable()
export class CloudTicketStore {
  constructor(
    @Inject(DatabaseService) readonly db: DatabaseService,
    @Inject(CloudCatalogService) readonly catalog: CloudCatalogService,
    @Inject(CloudTravellersService) private readonly travellers: CloudTravellersService,
  ) {}
  enabled() { return process.env.CLOUD_TICKETING_ENABLED === 'true'; }
  checkinEnabled() { return this.enabled() && process.env.CLOUD_CHECKIN_ENABLED === 'true'; }
  async initialize() {
    if (this.db.dialect !== 'mysql') throw new ServiceUnavailableException('票务资金存储需要 MySQL');
    for (const sql of cloudTicketSchema) await this.db.query(sql);
  }
  async initializeCheckin() {
    if (this.db.dialect !== 'mysql') throw new ServiceUnavailableException('云核销存储需要 MySQL');
    for (const sql of cloudCheckinSchema) await this.db.query(sql);
  }
  async read<T>(work: (tx: SqlExecutor, appid: string) => Promise<T>) {
    if (!this.enabled()) throw new ServiceUnavailableException('云票务资金流程尚未启用');
    return this.catalog.read(work);
  }
  async readOrder<T>(id: string, owner: string | undefined, work: (ctx: MoneyContext) => Promise<T>) {
    return this.read(async (tx, appid) => {
      const order = await this.loadOrder(tx, appid, id, owner);
      return work({ tx, appid, order, tripSuspended: !!order.suspension });
    });
  }
  async loadOrder(tx: SqlExecutor, appid: string, id: string, owner?: string) {
    const row = (await tx.query<StoredOrderSnapshot>(
      'SELECT owner_id,body,state,deadline_ms FROM cloud_bus_orders WHERE appid=$1 AND id=$2', [appid, id],
    )).rows[0];
    if (!row || (owner !== undefined && row.owner_id !== owner)) throw new NotFoundException('订单不存在或无权查看');
    return this.openOrderSnapshot(appid, id, row);
  }

  openOrderSnapshot(appid: string, id: string, row: StoredOrderSnapshot) {
    const aad = JSON.stringify(['bus-order-v1', appid, row.owner_id, id, row.state]);
    const order = openTraveller(row.body, aad) as CloudOrder;
    if (order.id !== id || order.ownerId !== row.owner_id || order.status !== row.state
      || Date.parse(order.reservation.paymentDeadline) !== Number(row.deadline_ms)) {
      throw new ConflictException('订单快照不一致');
    }
    return order;
  }
  async transaction<T>(id: string, owner: string | undefined, work: (ctx: MoneyContext) => Promise<T>) {
    if (!this.enabled()) throw new ServiceUnavailableException('云票务资金流程尚未启用');
    return this.catalog.snapshot(async (tx, appid) => {
      const order = await this.loadOrder(tx, appid, id, owner);
      return this.withLockedOrder(tx, appid, order, work);
    });
  }
  // Caller holds the catalog lock. Taking an owner lock here preserves the same lock order for a whole-trip cancellation.
  async withLockedOrder<T>(tx: SqlExecutor, appid: string, order: CloudOrder, work: (ctx: MoneyContext) => Promise<T>) {
    return this.travellers.withOwner(tx, appid, order.ownerId, async () => {
      const result = await work({ tx, appid, order, tripSuspended: !!order.suspension });
      const body = sealTraveller(order, JSON.stringify(['bus-order-v1', appid, order.ownerId, order.id, order.status]));
      await tx.query('UPDATE cloud_bus_orders SET state=$1,body=$2 WHERE appid=$3 AND id=$4',
        [order.status, body, appid, order.id]);
      return result;
    });
  }
  seal(kind: string, appid: string, id: string, value: unknown) {
    return sealTraveller(value, JSON.stringify(['cloud-money-v1', kind, appid, id]));
  }
  open<T>(kind: string, appid: string, id: string, body: string) {
    return openTraveller(body, JSON.stringify(['cloud-money-v1', kind, appid, id])) as T;
  }
  async payment(ctx: MoneyContext): Promise<Payment | undefined> {
    const row = (await ctx.tx.query<{ body: string }>(
      'SELECT body FROM cloud_bus_payments WHERE appid=$1 AND order_id=$2', [ctx.appid, ctx.order.id],
    )).rows[0];
    return row ? this.open<Payment>('payment', ctx.appid, ctx.order.id, row.body) : undefined;
  }
  async savePayment(ctx: MoneyContext, p: Payment) {
    await ctx.tx.query(`INSERT INTO cloud_bus_payments(appid,order_id,trade_no,state,updated_ms,body)
      VALUES($1,$2,$3,$4,$5,$6) ON DUPLICATE KEY UPDATE state=$4,updated_ms=$5,body=$6`,
    [ctx.appid, p.orderId, p.tradeNo, p.state, Date.now(), this.seal('payment', ctx.appid, p.orderId, p)]);
  }
  async tickets(ctx: MoneyContext): Promise<CloudTicket[]> {
    const rows = (await ctx.tx.query<{ id: string; body: string }>(
      'SELECT id,body FROM cloud_bus_tickets WHERE appid=$1 AND order_id=$2 ORDER BY id', [ctx.appid, ctx.order.id],
    )).rows;
    return rows.map(row => this.open<CloudTicket>('ticket', ctx.appid, row.id, row.body));
  }
  async saveTicket(ctx: MoneyContext, t: CloudTicket) {
    await ctx.tx.query(`INSERT INTO cloud_bus_tickets(appid,id,order_id,passenger_id,state,token_hash,body)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON DUPLICATE KEY UPDATE state=$5,body=$7`,
    [ctx.appid, t.id, t.orderId, t.passengerId, t.state, digest(t.token), this.seal('ticket', ctx.appid, t.id, t)]);
    await projectPartnerTicket(ctx.tx, ctx.appid, t);
  }
  async refund(ctx: MoneyContext, id: string) {
    const row = (await ctx.tx.query<{ body: string }>(
      'SELECT body FROM cloud_bus_refunds WHERE appid=$1 AND order_id=$2 AND id=$3',
      [ctx.appid, ctx.order.id, id],
    )).rows[0];
    if (!row) throw new NotFoundException('退票申请不存在');
    return this.open<CloudRefund>('refund', ctx.appid, id, row.body);
  }
  async saveRefund(ctx: MoneyContext, r: CloudRefund) {
    await ctx.tx.query(`INSERT INTO cloud_bus_refunds
      (appid,id,order_id,owner_id,request_key,payload_hash,state,version,updated_ms,body)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON DUPLICATE KEY UPDATE state=$7,version=$8,updated_ms=$9,body=$10`,
    [ctx.appid, r.id, r.orderId, r.ownerId, r.requestKey, r.payloadHash, r.state, r.version,
      Date.now(), this.seal('refund', ctx.appid, r.id, r)]);
  }
  async event(ctx: MoneyContext, actor: string, action: string) {
    await ctx.tx.query('INSERT INTO cloud_bus_events(appid,order_id,actor_id,action) VALUES($1,$2,$3,$4)',
      [ctx.appid, ctx.order.id, actor, action]);
  }
  async reservations(ctx: MoneyContext, state: 'HELD' | 'SOLD', seats: number) {
    const rows = (await ctx.tx.query<{ from_id: string; to_id: string; state: string; seats: number }>(
      'SELECT from_id,to_id,state,seats FROM cloud_bus_reservations WHERE appid=$1 AND order_id=$2',
      [ctx.appid, ctx.order.id],
    )).rows;
    if (rows.length !== ctx.order.reservation.segments.length || ctx.order.reservation.segments.some(segment =>
      !rows.some(row => row.from_id === segment.fromId && row.to_id === segment.toId
        && row.state === state && row.seats === seats))) throw new ConflictException('票款与原座位不一致，请人工核对');
  }
  async unlockOwner(ctx: MoneyContext) {
    await refreshBusOwnerLock(ctx.tx, ctx.appid, ctx.order.ownerId, ctx.order);
  }
  view(order: CloudOrder) {
    const { ownerId, ...rest } = order;
    return { ...rest, aftersalesEnabled: process.env.CLOUD_BUS_AFTERSALES_ENABLED === 'true', suspension: passengerSuspension(order), paymentEnabled: process.env.WECHAT_PAY_ENABLED === 'true',
      serverTime: new Date().toISOString(), passengers: order.passengers.map(maskedTraveller) };
  }
}
