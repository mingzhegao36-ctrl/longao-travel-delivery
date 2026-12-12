import { paymentNumbers, tradeNumber } from './cloud-order-numbers.js';
import { attributeOrder } from './bus-partners.js';
import { tripRoute } from './trip-route-plan.js';
import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger,
  NotFoundException, ServiceUnavailableException, type OnModuleDestroy, type OnModuleInit,
} from '@nestjs/common';
import { ticketPassenger } from './travellers.service.js';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseService, type SqlExecutor } from './database.service.js';
import { CloudCatalogService } from './cloud-catalog.service.js';
import { CloudTravellersService } from './cloud-travellers.service.js';
import { cloudBookingEnabled, cloudBusConfigured, cloudBusSchema } from './cloud-bus-storage.js';
import { type Traveller, type PassengerReference } from './travellers.service.js';
import { openTraveller, sealTraveller } from './traveller-crypto.js';
import { pricePassengers } from './bus-pricing.js';
import { closeUnpaidOrder } from './cloud-bus-order-close.js';
import { requireVerifiedPassengers } from './identity-verification-store.js';
import { busOrderSummary, cloudOrderView } from './bus-order-summary.js';
import { mayCreateBusOrder } from './bus-booking-access.js';
import { cloudBookingRequest, type CloudOrderRow as OrderRow } from './bus-booking-request.js';
import { orderField as field, orderObject as object, orderPassengerRefs as refs } from './cloud-bus-order-input.js';
import type { Route, Station, Trip } from './catalog.service.js';

import type { CloudOrder } from './cloud-bus-order-types.js';
export type { CloudOrder } from './cloud-bus-order-types.js';

@Injectable()
export class CloudBusOrdersService implements OnModuleInit,OnModuleDestroy {
  private readonly logger = new Logger(CloudBusOrdersService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private stopped = false;
  private sweepCursor: {deadline: number; id: string} | undefined;
  constructor(@Inject(DatabaseService) private readonly db:DatabaseService,@Inject(CloudCatalogService) private readonly catalog:CloudCatalogService,@Inject(CloudTravellersService) private readonly travellers:CloudTravellersService) {}
  async initialize(){if(this.db.dialect!=='mysql')throw new ServiceUnavailableException('云订单需要MySQL');for(const sql of cloudBusSchema)await this.db.query(sql);}
  private ready(){if(!cloudBusConfigured()||this.db.dialect!=='mysql')throw new ServiceUnavailableException('云订单尚未配置');}
  private buyer(owner: string, tripId: string, rows: { kind: string; body: Route | Station | Trip }[]) {
    this.ready();
    if (!cloudBookingEnabled()) throw new ServiceUnavailableException('当前尚未开放新预订');
    const trip = rows.find(row => row.kind === 'trips' && row.body.id === tripId)?.body as Trip | undefined;
    const current = rows.find(row => row.kind === 'routes' && row.body.id === trip?.routeId)?.body as Route | undefined;
    const route = current && trip && tripRoute(current, trip);
    const stations = rows.filter(row => row.kind === 'stations').map(row => row.body as Station);
    if (!mayCreateBusOrder(owner, route, stations)) {
      throw new ForbiddenException('该线路尚未向当前账号开放预订');
    }
  }
  private decode(appid:string,row:OrderRow):CloudOrder {
    const o=openTraveller(row.body,JSON.stringify(['bus-order-v1',appid,row.owner_id,row.id,row.state])) as CloudOrder;
    if(!o || o.id!==row.id || o.ownerId!==row.owner_id || o.status!==row.state || Date.parse(o.reservation.paymentDeadline)!==Number(row.deadline_ms))throw new ServiceUnavailableException('订单资料暂时无法读取');return o;
  }
  private encode(appid:string,o:CloudOrder){return sealTraveller(o,JSON.stringify(['bus-order-v1',appid,o.ownerId,o.id,o.status]));}
  private people(people:Traveller[],references:PassengerReference[]){
    const self=people.find(p=>p.isSelf);if(!self)throw new ConflictException('请先绑定本人资料');
    const selected=references.map(r=>{const p=people.find(p=>p.id===r.id);if(!p)throw new BadRequestException('乘客不存在或无权使用');if(p.version!==r.version)throw new ConflictException('乘客资料已更新，请重新选择');return p;});
    if(!selected.some(p=>p.id===self.id))throw new BadRequestException('下单人本人须同行');return selected.map(ticketPassenger);
  }
  async selection(trip: unknown, from: unknown, to: unknown) {
    this.ready();
    const result = await this.catalog.readSnapshot((tx, appid, rows) =>
      this.catalog.orderSelection(tx, appid, rows, field(trip, '班次', 36), field(from, '上车站', 36), field(to, '下车站', 36)),
    );
    return { ...result, serverTime: new Date().toISOString() };
  }
  async quote(owner: string, input: unknown) {
    if (input && typeof input === 'object' && (input as Record<string, unknown>).couponClaimId) {
      throw new ConflictException('云端票务优惠尚未开放');
    }
    this.ready();
    const data = object(input);
    const references = refs(data.passengerRefs);
    return this.catalog.readSnapshot(async (tx, appid, rows) => {
      const selection = await this.catalog.orderSelection(tx, appid, rows,
        field(data.tripId, '班次', 36), field(data.fromId, '上车站', 36), field(data.toId, '下车站', 36));
      this.buyer(owner, selection.tripId, rows);
      const people = await this.travellers.readPeople(tx, appid, owner);
      if (data.selectionVersion !== selection.selectionVersion) throw new ConflictException('班次或价格已变更，请刷新');
      const selected = this.people(people, references);
      const manualPassengerIds = await requireVerifiedPassengers(tx, appid, owner, selected, data.bookingKey);
      const price = pricePassengers(selected, selection.departureAt.slice(0, 10), selection.referenceFareFen);
      if (price.totalFen <= 0) throw new ConflictException('该区间尚未配置可支付票价');
      if (price.seatCount > selection.remaining) throw new ConflictException('所选区间余票不足');
      return { ...price, manualPassengerIds, remaining: selection.remaining };
    });
  }
  async create(owner: string, input: unknown) {
    return this.catalog.snapshot((tx, appid, rows) => this.createIn(tx, appid, rows, owner, input));
  }
  async createIn(tx: SqlExecutor, appid: string, rows: {
    kind: 'stations' | 'routes' | 'trips';
    body: Station | Route | Trip;
  }[], owner: string, input: unknown) {
    if (input && typeof input === 'object' && (input as Record<string, unknown>).couponClaimId)
      throw new ConflictException('云端票务优惠尚未开放');
    this.ready();
    const data = object(input), requestKey = field(data.requestKey, '提交标识', 80);
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestKey))
      throw new BadRequestException('提交标识无效');
    const c = object(data.contact), contact = {
      name: field(c.name, '联系人', 40), phone: field(c.phone, '电话', 11)
    };
    if (!/^1[3-9]\d{9}$/.test(contact.phone) || data.acknowledged !== true)
      throw new BadRequestException('请核对电话并确认测试订单说明');
    const canonical = {
      tripId: field(data.tripId, '班次', 36),
      fromId: field(data.fromId, '上车站', 36),
      toId: field(data.toId, '下车站', 36),
      selectionVersion: field(data.selectionVersion, '版本', 64),
      passengerRefs: refs(data.passengerRefs, true),
      contact,
      acknowledged: true,
    };
    const hash = createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
    return this.travellers.withOwner(tx, appid, owner, async (_tx, _app, people) => {
      const { row: prior, ended } = await cloudBookingRequest(tx, appid, owner, requestKey);
      if (prior) {
        if (prior.payload_hash !== hash)
          throw new ConflictException('提交标识已用于其他内容，请核对原订单');
        return cloudOrderView(this.decode(appid, prior));
      }
      if (canonical.passengerRefs.length > 5) throw new BadRequestException('每单最多选择 5 位乘车人');
      if (ended) {
        throw new ConflictException('上一次提交已结束，请重新选择班次');
      }
      const selection = await this.catalog.orderSelection(tx, appid, rows, canonical.tripId, canonical.fromId, canonical.toId);
      this.buyer(owner, selection.tripId, rows);
      if (selection.selectionVersion !== canonical.selectionVersion)
        throw new ConflictException('班次或区间价格已更新，请刷新');
      const passengers = this.people(people, canonical.passengerRefs);
      const manualPassengerIds = await requireVerifiedPassengers(tx, appid, owner, passengers, requestKey, true);
      const acknowledgedManualIds = data.acknowledgedManualIds;
      if (manualPassengerIds.length && (!Array.isArray(acknowledgedManualIds)
        || !manualPassengerIds.every(id => acknowledgedManualIds.includes(id)))) {
        throw new ConflictException('请重新报价，确认待查乘客须携带本人有效身份证件原件');
      }
      const pricing = pricePassengers(passengers, selection.departureAt.slice(0, 10), selection.referenceFareFen);
      if (pricing.totalFen <= 0)
        throw new ConflictException('该区间尚未配置可支付票价');
      if (pricing.seatCount > selection.remaining)
        throw new ConflictException('所选区间余票不足');
      const now = Date.now(), deadline = Math.min(now + 900000, Date.parse(selection.cutoffAt));
      if (deadline <= now)
        throw new ConflictException('上车站已停售');
      const id = randomUUID(), o: CloudOrder = {
        id,
        orderNo: tradeNumber(id),
        ownerId: owner,
        createdAt: new Date(now).toISOString(),
        businessType: 'BUS',
        status: 'SUBMITTED',
        paymentStatus: 'NOT_OPEN',
        paymentMode: 'NOT_CONNECTED',
        fulfillmentStatus: 'UNCONFIRMED',
        inventoryStatus: 'HELD',
        selection,
        ...(manualPassengerIds.length ? { manualPassengerIds } : {}),
        passengers,
        contact,
        pricing,
        amountDueFen: pricing.totalFen,
        dataMode: 'mysql-orders',
        reservation: {
          seats: pricing.seatCount,
          segments: selection.segments.map(s => ({
            fromId: s.fromId, toId: s.toId
          })),
          paymentDeadline: new Date(deadline).toISOString(),
        }
      };
      await tx.query(`INSERT INTO cloud_bus_orders
        (appid,id,owner_id,trip_id,request_key,payload_hash,state,deadline_ms,created_ms,body)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [
        appid, id, owner, canonical.tripId, requestKey, hash, o.status, deadline, now, this.encode(appid, o)
      ]);
      await attributeOrder(tx, appid, o, data.partnerScene);
      for (const s of o.reservation.segments)
        await tx.query('INSERT INTO cloud_bus_reservations(appid,order_id,trip_id,from_id,to_id,seats,state) VALUES($1,$2,$3,$4,$5,$6,$7)', [
          appid, id, canonical.tripId, s.fromId, s.toId, pricing.seatCount, 'HELD'
        ]);
      await tx.query('UPDATE cloud_traveller_locks SET self_locked=1 WHERE appid=$1 AND owner_id=$2', [appid, owner]);
      await this.event(tx, appid, o, 'SUBMITTED_AND_HELD');
      if (manualPassengerIds.length) await this.event(tx, appid, o, 'MANUAL_ID_REQUIRED');
      return cloudOrderView(o);
    });
  }
  private event(tx:SqlExecutor,appid:string,o:CloudOrder,action:string){return tx.query('INSERT INTO cloud_bus_events(appid,order_id,actor_id,action) VALUES($1,$2,$3,$4)',[appid,o.id,o.ownerId,action]);}
  async recover(owner: string, id: string, cancel = false) {
    this.ready();
    const before = await this.catalog.read(async (tx, appid) => {
      const row = (await tx.query<OrderRow>(
        'SELECT * FROM cloud_bus_orders WHERE appid=$1 AND owner_id=$2 AND id=$3', [appid, owner, id],
      )).rows[0];
      if (!row) throw new NotFoundException('订单不存在或无权查看');
      return this.decode(appid, row);
    });
    if (before.status !== 'SUBMITTED' || before.paymentMode === 'WECHAT_PAY'
      || (!cancel && Date.now() < Date.parse(before.reservation.paymentDeadline))) return cloudOrderView(before);
    return this.catalog.snapshot((tx, appid) => this.travellers.withOwner(tx, appid, owner, async () => {
      const row = (await tx.query<OrderRow>(
        'SELECT * FROM cloud_bus_orders WHERE appid=$1 AND owner_id=$2 AND id=$3', [appid, owner, id],
      )).rows[0];
      if (!row) throw new NotFoundException('订单不存在或无权查看');
      const order = this.decode(appid, row);
      if (order.paymentMode === 'WECHAT_PAY') return cloudOrderView(order);
      return cloudOrderView(await closeUnpaidOrder(tx, appid, order, cancel ? 'CANCEL' : 'EXPIRE'));
    }));
  }
  async detail(owner: string, id: string) {
    const order = await this.recover(owner, id);
    if (order.paymentMode !== 'WECHAT_PAY') return order;
    return this.catalog.read(async (tx, appid) => {
      const receipts = await paymentNumbers(tx, appid, [order.id]);
      return { ...order, transactionId: receipts.get(order.id) };
    });
  }
  async byRequest(owner: string, key: string, end = false) {
    this.ready();
    const result = async (tx: SqlExecutor, appid: string) => {
      const { row, ended } = await cloudBookingRequest(tx, appid, owner, key, end);
      return { order: row ? cloudOrderView(this.decode(appid, row)) : null, ...(end || ended ? { ended } : {}) };
    };
    if (!end) return this.catalog.read(result);
    return this.catalog.snapshot((tx, appid) => this.travellers.withOwner(tx, appid, owner, () => result(tx, appid)));
  }
  async list(owner: string, before?: unknown) {
    this.ready();
    return this.catalog.read(async (tx, appid) => {
      let boundary: OrderRow | undefined;
      if (before !== undefined) {
        const sql = 'SELECT * FROM cloud_bus_orders WHERE appid=$1 AND owner_id=$2 AND id=$3';
        boundary = (await tx.query<OrderRow>(sql, [appid, owner, field(before, '分页游标', 36)])).rows[0];
        if (!boundary) throw new BadRequestException('分页游标已失效');
      }
      const args: unknown[] = [appid, owner];
      if (boundary) args.push(boundary.created_ms, boundary.id);
      const cursorSql = boundary ? ' AND (created_ms<$3 OR (created_ms=$3 AND id<$4))' : '';
      const querySql = `SELECT * FROM cloud_bus_orders WHERE appid=$1 AND owner_id=$2${cursorSql} ORDER BY created_ms DESC,id DESC LIMIT 21`;
      const rows = (await tx.query<OrderRow>(querySql, args)).rows;
      const orders = rows.slice(0, 20).map(row => {
        const o = this.decode(appid, row);
        return {
          ...busOrderSummary(o, o.refundedSeats ?? 0),
          orderNo: tradeNumber(o.id),
          paymentEnabled: process.env.CLOUD_TICKETING_ENABLED === 'true' && process.env.WECHAT_PAY_ENABLED === 'true',
        };
      });
      return { orders, nextCursor: rows.length > 20 ? rows[19]!.id : '', dataMode: 'mysql-orders' };
    });
  }
  async sweep() {
    this.ready();
    if (this.running || this.stopped) return;
    this.running = this.runSweep();
    try {
      await this.running;
    } finally {
      this.running = undefined;
    }
  }
  private async runSweep() {
    const appid = process.env.WECHAT_APP_ID!;
    const cursor = this.sweepCursor;
    const args: unknown[] = [appid, Date.now()];
    if (cursor) args.push(cursor.deadline, cursor.id);
    const rows = (await this.db.query<OrderRow>(
      "SELECT id,owner_id,deadline_ms FROM cloud_bus_orders WHERE appid=$1 AND state='SUBMITTED' AND deadline_ms<=$2"
      + (cursor ? ' AND (deadline_ms>$3 OR (deadline_ms=$3 AND id>$4))' : '') + ' ORDER BY deadline_ms,id LIMIT 20', args,
    )).rows;
    // Rotate past unresolved records so anomalies cannot starve later expirations.
    this.sweepCursor = rows.length === 20 ? {deadline: Number(rows[19].deadline_ms), id: rows[19].id} : undefined;
    for (const row of rows) {
      if (this.stopped) return;
      try {
        await this.recover(row.owner_id, row.id);
      } catch {
        this.logger.warn('订单到期恢复未完成，保留原状态');
      }
    }
  }
  onModuleInit() {
    if (!cloudBusConfigured() || process.env.BUS_ORDER_WORKER_ENABLED === 'false') return;
    this.timer = setInterval(() => {
      void this.sweep().catch(() => this.logger.warn('订单恢复任务暂不可用'));
    }, 30000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }
}
