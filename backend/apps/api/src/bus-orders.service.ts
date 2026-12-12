import {allocateBusDiscount,busCouponDiscount} from './bus-coupon-policy.js';
import {consumeCoupon,ensureOperations} from './operations-policy.js';
import { busOrderSummary } from './bus-order-summary.js';
import { bookingRequestEnded, bookingRequestMarker } from './bus-booking-request.js';
import { pricePassengers, type BusPricing } from './bus-pricing.js';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { CatalogService } from './catalog.service.js';
import { maskedTraveller, TravellersService, type Traveller, type PassengerReference } from './travellers.service.js';

type Selection = ReturnType<CatalogService['orderSelection']>;
export interface BusOrder {
  id: string; orderNo: string; createdAt: string; businessType: 'BUS';
  status: 'SUBMITTED' | 'PAID' | 'CANCELLED' | 'EXPIRED' | 'REVIEW'; paymentStatus: 'NOT_OPEN' | 'UNPAID' | 'PENDING' | 'PAID' | 'CLOSED' | 'REVIEW'; fulfillmentStatus: 'UNCONFIRMED'; inventoryStatus: 'NOT_RESERVED' | 'HELD' | 'SOLD' | 'RELEASED';
  paymentMode?: 'LOCAL_SIMULATION'; paymentId?: string; closeReason?: 'CANCEL' | 'EXPIRE';
  reservation?: { seats: number; segments: { fromId: string; toId: string }[]; paymentDeadline: string };
  selection: Selection; passengers: ({ name: string } | Traveller)[]; contact: { name: string; phone: string };
  couponClaimId?:string; amountDueFen: number | null; pricing?: BusPricing; dataMode: 'local-persisted-demo';
}
function publicOrder(order: BusOrder) {
  return { ...order, serverTime: new Date().toISOString(), passengers: order.passengers.map(person => 'documentNumber' in person ? maskedTraveller(person) : person) };
}
function textField(value: unknown, label: string, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new BadRequestException(`${label}须填写且不超过 ${max} 字`);
  return value.trim();
}
function passengerReferences(value: unknown, replay = false): PassengerReference[] {
  let refs: PassengerReference[];
      if (!Array.isArray(value) || value.length < 1 || value.length > (replay ? 9 : 5)) throw new BadRequestException('本地演示请选择 1 至 5 位乘车人');
      refs = value.map((value: unknown) => {
        const ref = value && typeof value === 'object' ? value as Record<string, unknown> : {};
        if (!Number.isSafeInteger(ref.version) || Number(ref.version) < 1) throw new BadRequestException('乘客版本无效，请重新选择');
        return { id: textField(ref.id, '乘客标识', 80), version: Number(ref.version) };
      });
      if (new Set(refs.map(ref => ref.id)).size !== refs.length) throw new BadRequestException('同一乘客不能重复选择');
  return refs;
}
@Injectable()
export class BusOrdersService {
  constructor(@Inject(CatalogService) private readonly catalog: CatalogService, @Inject(TravellersService) private readonly travellers: TravellersService) {}
  selection(trip: unknown, from: unknown, to: unknown) {
    const result = this.catalog.orderSelection(textField(trip, '班次', 80), textField(from, '上车站', 80), textField(to, '下车站', 80));
    return { ...result, serverTime: new Date().toISOString() };
  }
  quote(ownerId: string, input: unknown) {
    if(!input || typeof input!=='object' || Array.isArray(input))throw new BadRequestException('请提交有效的乘客选择');
    const data=input as Record<string,unknown>, refs=passengerReferences(data.passengerRefs);
    return this.catalog.transaction(db=>{
      const selection=this.selection(data.tripId,data.fromId,data.toId);
      if(data.selectionVersion!==selection.selectionVersion)throw new ConflictException('班次或区间价格已更新，请刷新后核对');
      const people=this.travellers.resolveForOrder(db,ownerId,refs);
      let pricing:BusPricing = pricePassengers(people,selection.departureAt.slice(0,10),selection.referenceFareFen);
      if(data.couponClaimId)pricing=allocateBusDiscount(pricing,busCouponDiscount(db,ownerId,textField(data.couponClaimId,'优惠券',80),pricing.totalFen));
      if (pricing.seatCount > selection.remaining) throw new ConflictException('所选区间余票不足，请减少乘客或重新查询班次');
      return { ...pricing, remaining: selection.remaining };
    });
  }
  create(ownerId: string, input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('请填写订单信息');
    const data = input as Record<string, unknown>;
    const couponClaimId=data.couponClaimId?textField(data.couponClaimId,'优惠券',80):'';
    const requestKey = textField(data.requestKey, '提交标识', 80);
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestKey)) throw new BadRequestException('提交标识无效，请重新进入填写页');
    const tripId = textField(data.tripId, '班次', 80), fromId = textField(data.fromId, '上车站', 80), toId = textField(data.toId, '下车站', 80);
    const selectionVersion = textField(data.selectionVersion, '班次版本', 64);
    let passengerRefs: PassengerReference[] | undefined;
    let legacyPassengers: { name: string }[] | undefined;
    if (data.passengerRefs !== undefined) {
      passengerRefs = passengerReferences(data.passengerRefs, true);
    } else {
      // Legacy payloads may recover an existing submission, but cannot create a new order.
      if (!Array.isArray(data.passengers) || data.passengers.length < 1 || data.passengers.length > 9) throw new BadRequestException('请从常用乘客中选择乘车人');
      legacyPassengers = data.passengers.map((p: unknown) => ({ name: textField(p && typeof p === 'object' ? (p as Record<string, unknown>).name : undefined, '乘车人姓名', 40) }));
    }
    const contactData = data.contact && typeof data.contact === 'object' ? data.contact as Record<string, unknown> : {};
    const contact = { name: textField(contactData.name, '联系人', 40), phone: textField(contactData.phone, '联系电话', 11) };
    if (!/^1[3-9]\d{9}$/.test(contact.phone)) throw new BadRequestException('请填写有效的 11 位手机号码');
    if (data.acknowledged !== true) throw new BadRequestException('请确认本地演示订单说明');
    // Ignore client-supplied owner, price, reservation, deadline and status.
    const canonical = passengerRefs
      ? { tripId, fromId, toId, selectionVersion, passengerRefs, contact, acknowledged: true,...(couponClaimId?{couponClaimId}:{}) }
      : { tripId, fromId, toId, selectionVersion, passengers: legacyPassengers, contact, acknowledged: true };
    const payloadHash = createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
    return this.catalog.transaction(db => {
      const existing = db.prepare('SELECT payload_hash, body FROM bus_orders WHERE owner_id = ? AND request_key = ?').get(ownerId, requestKey);
      if (existing) {
        if (existing.payload_hash !== payloadHash) throw new ConflictException('此提交标识已用于另一份内容，请先核对原订单');
        return publicOrder(JSON.parse(String(existing.body)) as BusOrder);
      }
      const selection = this.catalog.orderSelection(tripId, fromId, toId);
      if (db.prepare('SELECT 1 FROM bus_order_events WHERE order_id=? AND actor_id=? AND action=?')
        .get(bookingRequestMarker(ownerId, requestKey), ownerId, bookingRequestEnded)) {
        throw new ConflictException('上一次提交已结束，请重新选择班次');
      }
      if (selection.selectionVersion !== selectionVersion) throw new ConflictException('班次、站点或参考价已更新，请刷新班次信息并重新核对后提交');
      if (passengerRefs && passengerRefs.length > 5) throw new BadRequestException('每单最多选择 5 位乘车人');
      if (!passengerRefs) throw new BadRequestException('请刷新页面，从常用乘客中选择并包含本人');
      const passengers = this.travellers.resolveForOrder(db, ownerId, passengerRefs);
      let pricing:BusPricing = pricePassengers(passengers, selection.departureAt.slice(0,10), selection.referenceFareFen);
      const id = randomUUID(), createdAt = new Date().toISOString();
      if(couponClaimId)pricing=allocateBusDiscount(pricing,consumeCoupon(db,ownerId,couponClaimId,id,pricing.totalFen));
      const deadline = new Date(Math.min(Date.parse(createdAt) + 15 * 60000, Date.parse(selection.cutoffAt))).toISOString();
      const reservation = this.catalog.reserveOrder(id, tripId, fromId, toId, pricing.seatCount, deadline, createdAt);
      const order: BusOrder = { id, orderNo: `LY${id.replace(/-/g, '').toUpperCase()}`, createdAt, businessType: 'BUS', status: 'SUBMITTED', paymentStatus: 'UNPAID', paymentMode: 'LOCAL_SIMULATION', fulfillmentStatus: 'UNCONFIRMED', inventoryStatus: 'HELD', reservation, selection, passengers, contact, pricing, amountDueFen: pricing.totalFen,...(couponClaimId?{couponClaimId}:{}), dataMode: 'local-persisted-demo' };
      db.prepare('INSERT INTO bus_orders(id,owner_id,request_key,payload_hash,body,created_at) VALUES(?,?,?,?,?,?)').run(id, ownerId, requestKey, payloadHash, JSON.stringify(order), createdAt);
      db.prepare('INSERT INTO bus_order_events(order_id,actor_id,action,created_at) VALUES(?,?,?,?)').run(id, ownerId, 'SUBMITTED', createdAt);
      db.prepare('INSERT INTO bus_order_events(order_id,actor_id,action,created_at) VALUES(?,?,?,?)').run(id, ownerId, 'INVENTORY_HELD', createdAt);
      return publicOrder(order);
    });
  }
  coupons(ownerId:string){return this.catalog.transaction(db=>{ensureOperations(db);return {claims:db.prepare('SELECT c.id,c.body,p.body coupon FROM ops_coupon_claims c JOIN ops_coupons p ON p.id=c.coupon_id WHERE c.owner_id=? AND c.order_id IS NULL').all(ownerId).map(r=>{const p=JSON.parse(String(r.coupon));return {id:String(r.id),name:p.name,discountFen:p.discountFen,minSpendFen:p.minSpendFen,expiresAt:p.expiresAt,enabled:p.enabled};}).filter(c=>c.enabled&&Date.parse(c.expiresAt)>Date.now()),notice:'暂行：每单一券，按逐票原价比例分摊；退款按优惠后实付。未付款确认关闭才退券，付款后退票不退券。'};});}
  list(ownerId: string, before?: unknown) {
    let cursor = '';
    if (before !== undefined) cursor = textField(before, '分页游标', 36);
    return this.catalog.transaction(db => {
      let boundary = '';
      if (cursor) {
        const row = db.prepare('SELECT created_at FROM bus_orders WHERE owner_id = ? AND id = ?').get(ownerId, cursor);
        if (!row) throw new BadRequestException('订单分页已失效，请刷新');
        boundary = String(row.created_at);
      }
      const query = `SELECT o.body,
        (SELECT COUNT(*) FROM bus_ticket_releases r WHERE r.order_id = o.id) AS refundedSeats
        FROM bus_orders o WHERE owner_id = ?`;
      const page = ' ORDER BY created_at DESC, id DESC LIMIT 21';
      const rows = cursor
        ? db.prepare(query + ' AND (created_at < ? OR (created_at = ? AND id < ?))' + page)
          .all(ownerId, boundary, boundary, cursor)
        : db.prepare(query + page).all(ownerId);
      const orders = rows.slice(0, 20).map(row =>
        busOrderSummary(JSON.parse(String(row.body)) as BusOrder, Number(row.refundedSeats)));
      return {
        orders,
        nextCursor: rows.length > 20 ? orders.at(-1)!.id : '',
        dataMode: 'local-persisted-demo',
      };
    });
  }
  detail(ownerId: string, id: string) {
    return this.catalog.transaction(db => {
      const row = db.prepare('SELECT body FROM bus_orders WHERE owner_id = ? AND id = ?').get(ownerId, id);
      if (!row) throw new NotFoundException('订单不存在或无权查看');
      const order=JSON.parse(String(row.body)) as BusOrder;
      const sw=db.prepare('SELECT body FROM suspension_orders WHERE order_id=?').get(id);const suspension=sw?JSON.parse(String(sw.body)):undefined;
      const refundedSeats=Number(db.prepare('SELECT COUNT(*) total FROM bus_ticket_releases WHERE order_id=?').get(id)!.total);
      const refundedFen=Number(db.prepare("SELECT COALESCE(SUM(amount_fen),0) total FROM refund_receipts WHERE refund_id IN (SELECT id FROM bus_refunds WHERE order_id=?) OR refund_id IN (SELECT a.id FROM ticket_money_refunds a JOIN bus_refunds r ON r.id=a.parent_id WHERE r.order_id=? AND a.kind='BUS') OR refund_id IN (SELECT a.id FROM ticket_money_refunds a WHERE json_extract(a.body,'$.orderId')=? AND a.kind IN ('SUSPENSION','CARE'))").get(id,id,id)!.total);
      return {...publicOrder(order),...(suspension?{suspension:{state:suspension.state,message:suspension.message,amountFen:suspension.amountFen}}:{}),...(refundedSeats?{refundedSeats,refundedFen,remainingSeats:Math.max(0,(order.reservation?.seats||0)-refundedSeats)}:{})};
    });
  }
  byRequest(ownerId: string, key: string) {
    return this.catalog.transaction(db => {
      const row = db.prepare('SELECT body FROM bus_orders WHERE owner_id = ? AND request_key = ?').get(ownerId, key);
      if (row) return { order: publicOrder(JSON.parse(String(row.body)) as BusOrder) };
      const ended = db.prepare('SELECT 1 FROM bus_order_events WHERE order_id=? AND actor_id=? AND action=?')
        .get(bookingRequestMarker(ownerId, key), ownerId, bookingRequestEnded);
      return { order: null, ...(ended ? { ended: true } : {}) };
    });
  }
  endRequest(owner: string, key: string) {
    const marker = bookingRequestMarker(owner, key);
    return this.catalog.transaction(db => {
      const row = db.prepare('SELECT body FROM bus_orders WHERE owner_id=? AND request_key=?').get(owner, key);
      if (row) return { order: publicOrder(JSON.parse(String(row.body)) as BusOrder), ended: false };
      const ended = db.prepare('SELECT 1 FROM bus_order_events WHERE order_id=? AND actor_id=? AND action=?');
      if (!ended.get(marker, owner, bookingRequestEnded)) {
        db.prepare('INSERT INTO bus_order_events(order_id,actor_id,action,created_at) VALUES(?,?,?,?)')
          .run(marker, owner, bookingRequestEnded, new Date().toISOString());
      }
      return { order: null, ended: true };
    });
  }
}
