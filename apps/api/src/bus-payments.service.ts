import {ticketNotice} from './ticket-notices.js';
import {releaseUnpaidBusCoupon} from './bus-coupon-policy.js';
import { tripSuspended, requireRunningTrip } from './trip-suspension.js';
import { ConflictException, Inject, Injectable, NotFoundException, type OnModuleInit, type OnModuleDestroy } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { issueTickets } from './bus-tickets.js';
import { demoEnabled } from './auth.service.js';
import { CatalogService } from './catalog.service.js';
import { BusOrdersService } from './bus-orders.service.js';
import { LocalPaymentGateway, type GatewayResult } from './payment-gateway.js';

import { readOrder, readAttempt, storeAttempt, storeOrder, type Attempt } from './bus-payment-records.js';

@Injectable()
export class BusPaymentsService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private stopped = false;
  constructor(@Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(BusOrdersService) private readonly orders: BusOrdersService,
    @Inject(LocalPaymentGateway) private readonly gateway: LocalPaymentGateway) {}

  onModuleInit() {
    if (demoEnabled() && process.env.PAYMENT_WORKER_ENABLED !== 'false') {
      this.timer = setInterval(() => {
        if (!this.running) this.running = this.sweep().catch(() => { /* Persistent rows are retried next tick. */ }).finally(() => { this.running = undefined; });
      }, 1000);
      this.timer.unref();
    }
  }
  async onModuleDestroy() { this.stopped = true; if (this.timer) clearInterval(this.timer); await this.running; }
  private ensureAttempt(id: string, owner?: string, reason?: 'CANCEL' | 'EXPIRE', start = false) {
    return this.catalog.transaction(db => {
      const order = readOrder(db, id, owner);
      if(start)requireRunningTrip(db,order.selection.tripId);
      if(tripSuspended(db,order.selection.tripId))reason='CANCEL';
      if (!order.reservation || order.amountDueFen === null || order.inventoryStatus === 'NOT_RESERVED') throw new ConflictException('历史订单未预留，不可发起支付或关闭释放；请重新选择班次');
      let a = readAttempt(db, id);
      if (order.status !== 'SUBMITTED') return a;
      const expired = Date.now() >= Date.parse(order.reservation.paymentDeadline) || Date.now() >= Date.parse(order.selection.cutoffAt);
      if (start && (expired || a?.closeReason)) throw new ConflictException('付款已截止或正在取消，请核对结果');
      if (!a) {
        a = { id: `LP${order.id.replace(/-/g, '')}`, orderId: id, amountFen: order.amountDueFen, currency: 'CNY', appId: 'local-app', merchantId: 'local-merchant', deadline: order.reservation.paymentDeadline, state: 'PENDING', checks: 0 };
        order.paymentId = a.id; order.paymentMode = 'LOCAL_SIMULATION'; order.paymentStatus = 'PENDING';
        storeOrder(db, order, 'PAYMENT_PREPARED', owner);
      }
      const closeReason = reason || (expired ? 'EXPIRE' : undefined);
      if (closeReason && !a.closeReason) {
        a.closeReason = closeReason; order.closeReason = closeReason; order.paymentStatus = 'PENDING';
        storeOrder(db, order, `${closeReason}_REQUESTED`, owner);
      }
      storeAttempt(db, a); return a;
    });
  }
  async prepare(owner: string, id: string) {
    const a = this.ensureAttempt(id, owner, undefined, true);
    if (a) await this.reconcile(a);
    return this.orders.detail(owner, id);
  }
  async settleSuspended(id:string) {
    this.catalog.transaction(db=>{const o=readOrder(db,id);if(!tripSuspended(db,o.selection.tripId))throw new ConflictException('班次未停运');});
    const a=this.ensureAttempt(id,undefined,'CANCEL');
    if(a)await this.reconcile(a,true);
  }
  async cancel(owner: string, id: string) {
    const order = this.orders.detail(owner, id);
    if (order.status === 'PAID') throw new ConflictException('订单已付款，不能按未付款取消，请联系售后');
    const a = this.ensureAttempt(id, owner, 'CANCEL');
    if (a && a.state !== 'CLOSED' && a.state !== 'REVIEW') await this.reconcile(a);
    return this.orders.detail(owner, id);
  }
  async recover(owner: string, id: string) {
    const order = this.orders.detail(owner, id);
    if (order.reservation && order.status === 'SUBMITTED') {
      const a = this.ensureAttempt(id, owner);
      if (a) await this.reconcile(a);
    }
    // Retry-safe upgrade for earlier paid local orders; never invent a receipt.
    this.catalog.transaction(db => { const latest=readOrder(db,id,owner); if(latest.status==='PAID')issueTickets(db,latest); });
    return this.orders.detail(owner, id);
  }
  async simulatePay(owner: string, id: string) {
    const a = this.ensureAttempt(id, owner, undefined, true);
    if (!a) throw new ConflictException('订单不可支付');
    await this.reconcile(a);
    const current = this.catalog.transaction(db => readAttempt(db, id)!);
    if (current.closeReason || current.state === 'CLOSED' || current.state === 'REVIEW') throw new ConflictException('订单正在关闭或待人工核对');
    await this.gateway.simulatePay(current);
    await this.callback(this.gateway.notification(a.id));
    return this.orders.detail(owner, id);
  }
  async callback(input: unknown) {
    const event = this.gateway.verify(input), hash = createHash('sha256').update(event.payload).digest('hex');
    const a = this.catalog.transaction(db => {
      const old = db.prepare('SELECT payload_hash FROM payment_callbacks WHERE event_id=?').get(event.eventId);
      if (old && old.payload_hash !== hash) throw new ConflictException('通知标识冲突');
      const row = db.prepare('SELECT body FROM payment_attempts WHERE id=?').get(event.paymentId);
      if (!row) throw new NotFoundException('支付单不存在');
      db.prepare('INSERT OR IGNORE INTO payment_callbacks(event_id,payment_id,payload_hash,received_at) VALUES(?,?,?,?)').run(event.eventId, event.paymentId, hash, new Date().toISOString());
      // Replays also reconcile: an earlier delivery may have committed the inbox
      // just before a process crash. Effects themselves are transactional/idempotent.
      return JSON.parse(String(row.body)) as Attempt;
    });
    const handled = await this.reconcile(a, true);
    this.finishCallback(event.eventId, handled);
    return { accepted: true, mode: 'LOCAL_SIMULATION' };
  }
  private matches(a: Attempt, r: GatewayResult) {
    return ['id','orderId','amountFen','currency','appId','merchantId','deadline'].every(k => a[k as keyof Attempt] === r[k as keyof GatewayResult]);
  }
  private finishCallback(eventId: string, handled: boolean) {
    if (!this.stopped) this.catalog.transaction(db => db.prepare('UPDATE payment_callbacks SET processed=?,next_check_at=? WHERE event_id=?').run(Number(handled), Date.now()+5000, eventId));
  }
  private async reconcile(input: Attempt, force = false) {
    let a = this.catalog.transaction(db => readAttempt(db, input.orderId)!);
    if (!force && ['PAID','CLOSED','REVIEW'].includes(a.state)) return true;
    try {
      let result = await this.gateway.query(a);
      if (this.stopped) return false;
      // Refresh cancellation intent AFTER the I/O, not from a stale request.
      a = this.catalog.transaction(db => readAttempt(db, a.orderId)!);
      if (this.matches(a, result) && ['ABSENT','UNPAID'].includes(result.state) && !['PAID','CLOSED','REVIEW'].includes(a.state)) {
        if (!a.closeReason && Date.now() >= Date.parse(a.deadline)) a = this.ensureAttempt(a.orderId, undefined, 'EXPIRE')!;
        result = a.closeReason ? await this.gateway.close(a) : result.state === 'ABSENT' ? await this.gateway.ensure(a) : result;
      }
      if (this.stopped) return false;
      this.apply(a, result);
      return result.state !== 'UNKNOWN' && result.state !== 'ABSENT';
    } catch {
      if (this.stopped) return false;
      this.catalog.transaction(db => {
        const current = readAttempt(db, a.orderId)!;
        if (['PAID','CLOSED','REVIEW'].includes(current.state)) return;
        current.state = 'PENDING'; current.lastError = 'GATEWAY_OR_COMMIT_UNCERTAIN'; current.checks++;
        storeAttempt(db, current, Math.min(60000, 5000 * current.checks));
        const order = readOrder(db, a.orderId);
        if (order.paymentStatus !== 'PENDING') { order.paymentStatus = 'PENDING'; storeOrder(db, order, 'PAYMENT_RESULT_PENDING'); }
      });
      return false;
    }
  }
  private apply(input: Attempt, result: GatewayResult) {
    this.catalog.transaction(db => {
      const a = readAttempt(db, input.orderId)!, order = readOrder(db, a.orderId);
      const review = (code: string) => {
        db.prepare('INSERT OR IGNORE INTO payment_anomalies VALUES(?,?,?,?)').run(a.id, code, JSON.stringify(result), new Date().toISOString());
        if (a.state !== 'REVIEW') {
          a.state = 'REVIEW'; order.status = 'REVIEW'; order.paymentStatus = 'REVIEW';
          storeOrder(db, order, `PAYMENT_REVIEW_${code}`);
        }
        storeAttempt(db, a);
      };
      if (!this.matches(a, result)) { review('IDENTITY_OR_AMOUNT_MISMATCH'); return; }
      if (!['ABSENT','UNPAID','PAID','CLOSED','UNKNOWN'].includes(result.state) || (result.state === 'CLOSED' && (result.paidAt || result.transactionId))) { review('INVALID_GATEWAY_STATE'); return; }
      // A later valid receipt must still be recorded for a manually reviewed
      // order; recording money is separate from restoring booking fulfillment.
      if (a.state === 'REVIEW' && result.state !== 'PAID') return;
      if (result.state === 'UNKNOWN' || result.state === 'ABSENT') {
        if (!['PAID','CLOSED'].includes(a.state)) { a.state = 'PENDING'; a.checks++; order.paymentStatus = 'PENDING'; storeAttempt(db, a, Math.min(60000, 5000 * a.checks)); db.prepare('UPDATE bus_orders SET body=? WHERE id=?').run(JSON.stringify(order), order.id); }
        return;
      }
      if (result.state === 'UNPAID') {
        if (!['PAID','CLOSED'].includes(a.state)) { a.state = a.closeReason ? 'PENDING' : 'UNPAID'; order.paymentStatus = a.state; a.lastError = undefined; storeAttempt(db, a); db.prepare('UPDATE bus_orders SET body=? WHERE id=?').run(JSON.stringify(order), order.id); }
        return;
      }
      const rows = db.prepare('SELECT from_id,to_id,seats,state FROM bus_reservations WHERE order_id=?').all(order.id);
      const reservation = order.reservation!;
      const complete = rows.length === reservation.segments.length && reservation.segments.every(s => rows.some(r => r.from_id === s.fromId && r.to_id === s.toId && r.seats === reservation.seats));
      if (result.state === 'PAID') {
        if (!result.transactionId || !result.paidAt || !Number.isFinite(Date.parse(result.paidAt))) { review('INVALID_RECEIPT'); return; }
        const receipt = db.prepare('SELECT * FROM payment_receipts WHERE payment_id=? OR transaction_id=?').get(a.id, result.transactionId);
        if (receipt && (receipt.payment_id !== a.id || receipt.transaction_id !== result.transactionId || receipt.amount_fen !== a.amountFen)) { review('RECEIPT_CONFLICT'); return; }
        db.prepare('INSERT OR IGNORE INTO payment_receipts VALUES(?,?,?,?,?,?,?)').run(a.id, result.transactionId, order.id, a.amountFen, a.currency, result.paidAt, 'LOCAL_SIMULATION');
        if (a.state === 'REVIEW') { review('REVIEW_RECEIPT'); return; }
        if (order.inventoryStatus === 'RELEASED' || Date.parse(result.paidAt) >= Date.parse(a.deadline)) { review('LATE_OR_AFTER_RELEASE_RECEIPT'); return; }
        if (!complete || rows.some(r => !['HELD','SOLD'].includes(String(r.state)))) { review('INVENTORY_MISMATCH'); return; }
        if (a.state === 'PAID') { issueTickets(db, order); return; }
        db.prepare("UPDATE bus_reservations SET state='SOLD' WHERE order_id=? AND state='HELD'").run(order.id);
        a.state = 'PAID'; order.status = 'PAID'; order.paymentStatus = 'PAID'; order.inventoryStatus = 'SOLD';
        storeOrder(db, order, 'PAYMENT_CONFIRMED');
        issueTickets(db, order);
        ticketNotice(db,order.id,'paid:'+order.id,'购票付款已确认','逐人票券已生成，可在订单查看乘车信息及二维码');
      } else {
        if (a.state === 'CLOSED') return;
        if (a.state === 'PAID') { review('CLOSE_AFTER_RECEIPT'); return; }
        if (!a.closeReason) { review('UNREQUESTED_CLOSE'); return; }
        if (!complete || rows.some(r => r.state !== 'HELD')) { review('INVENTORY_MISMATCH'); return; }
        db.prepare("UPDATE bus_reservations SET state='RELEASED' WHERE order_id=? AND state='HELD'").run(order.id);
        a.state = 'CLOSED'; order.status = a.closeReason === 'CANCEL' ? 'CANCELLED' : 'EXPIRED'; order.paymentStatus = 'CLOSED'; order.inventoryStatus = 'RELEASED';
        storeOrder(db, order, 'INVENTORY_RELEASED');
        if(order.couponClaimId)releaseUnpaidBusCoupon(db,order.id);
      }
      a.lastError = undefined; storeAttempt(db, a);
    });
  }
  async sweep() {
    if (this.stopped || !demoEnabled()) return;
    const expired = this.catalog.transaction(db => db.prepare(`SELECT id FROM bus_orders WHERE json_extract(body,'$.status')='SUBMITTED'
      AND json_extract(body,'$.inventoryStatus')='HELD' AND json_extract(body,'$.reservation.paymentDeadline') <= ?
      AND NOT EXISTS (SELECT 1 FROM payment_attempts p WHERE p.order_id=bus_orders.id) ORDER BY created_at LIMIT 20`).all(new Date().toISOString()).map(r => String(r.id)));
    for (const id of expired) this.ensureAttempt(id, undefined, 'EXPIRE');
    const due = this.catalog.transaction(db => {
      const rows = db.prepare(`SELECT body FROM payment_attempts WHERE next_check_at <= ? AND json_extract(body,'$.state') IN ('PENDING','UNPAID') ORDER BY next_check_at LIMIT 20`).all(Date.now());
      const attempts = rows.map(r => JSON.parse(String(r.body)) as Attempt);
      for (const a of attempts) db.prepare('UPDATE payment_attempts SET next_check_at=? WHERE order_id=?').run(Date.now() + 5000, a.orderId);
      return attempts;
    });
    for (const a of due) { if (this.stopped) break; await this.reconcile(a); }
    if (this.stopped) return;
    const inbox = this.catalog.transaction(db => db.prepare(`SELECT c.event_id,p.body FROM payment_callbacks c JOIN payment_attempts p ON p.id=c.payment_id WHERE c.processed=0 AND c.next_check_at<=? ORDER BY c.next_check_at LIMIT 20`).all(Date.now()));
    for (const row of inbox) {
      if (this.stopped) break;
      const handled = await this.reconcile(JSON.parse(String(row.body)), true);
      this.finishCallback(String(row.event_id), handled);
    }
  }
}
