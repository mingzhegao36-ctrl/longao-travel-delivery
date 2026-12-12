import { ConflictException, Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { receiptNumber } from './cloud-order-numbers.js';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Principal } from './access.js';
import { CloudTicketStore, tradeNumber } from './cloud-ticket-store.js';
import { CloudWechatGateway } from './cloud-wechat-gateway.js';
import { moneyPrincipal, paymentResult } from './cloud-money-validation.js';
import type { MoneyContext, Payment } from './cloud-ticket-types.js';
import { WechatPayApiError } from './wechat-pay-client.js';
import { registerUnticketedRefund } from './cloud-unticketed-refund.js';
import { CloudRefundSettlementService } from './cloud-refund-settlement.service.js';
import { minimumPrepayWindowMs, paymentCheckIntervalMs, finishUnpaidOrder } from './cloud-payment-close.js';

@Injectable()
export class CloudBusPaymentsService {
  private readonly logger = new Logger(CloudBusPaymentsService.name);
  constructor(
    @Inject(CloudTicketStore) readonly store: CloudTicketStore,
    @Inject(CloudWechatGateway) readonly gateway: CloudWechatGateway,
    @Inject(CloudRefundSettlementService) readonly settlement: CloudRefundSettlementService,
  ) {}
  async prepare(p: Principal, id: string) {
    const owner = moneyPrincipal(p, 'USER', 'own.orders');
    if (!this.gateway.enabled()) throw new ServiceUnavailableException('真实付款尚未开放');
    const client = this.gateway.client();
    const account = this.gateway.account();
    const prepared = await this.store.transaction(id, owner, async ctx => {
      const prior = await this.store.payment(ctx);
      if (prior) return { payment: prior, send: false, deadline: ctx.order.reservation.paymentDeadline };
      const o = ctx.order;
      if (ctx.tripSuspended) throw new ConflictException('班次已停运');
      if (Date.parse(o.reservation.paymentDeadline) - Date.now() < minimumPrepayWindowMs) {
        throw new ConflictException('距付款截止时间不足，请取消原订单后重新选班');
      }
      if (o.status !== 'SUBMITTED' || o.paymentStatus !== 'NOT_OPEN' || o.paymentMode !== 'NOT_CONNECTED'
        || Date.now() >= Date.parse(o.reservation.paymentDeadline) || o.amountDueFen <= 0) {
        throw new ConflictException('订单不可新发起付款，请核对原单');
      }
      await this.store.reservations(ctx, 'HELD', o.reservation.seats);
      const user = (await ctx.tx.query<{ openid: string }>(
        'SELECT openid FROM auth_users WHERE appid=$1 AND id=$2', [ctx.appid, owner],
      )).rows[0];
      if (!user?.openid || account.appId !== ctx.appid) throw new ConflictException('付款人身份不一致');
      const payment: Payment = { ...account, orderId: id, tradeNo: tradeNumber(id), openid: user.openid,
        amountFen: o.amountDueFen, state: 'SENDING' };
      o.paymentMode = 'WECHAT_PAY';
      o.paymentStatus = 'PENDING';
      await this.store.savePayment(ctx, payment);
      await this.store.event(ctx, owner, 'WECHAT_PREPAY_PREPARED');
      return { payment, send: true, deadline: o.reservation.paymentDeadline };
    });
    if (prepared.send && Date.parse(prepared.deadline) - Date.now() < minimumPrepayWindowMs) {
      await this.store.transaction(id, owner, async ctx => {
        const payment = await this.store.payment(ctx);
        if (payment?.state === 'SENDING') {
          await finishUnpaidOrder(this.store, ctx, payment, 'CANCEL', 'NEVER_OPENED');
        }
      });
      throw new ConflictException('距付款截止时间不足，原订单已取消，请重新选班');
    }
    if (prepared.send) {
      let parameters: Payment['parameters'];
      try {
        parameters = await client.prepay({ outTradeNo: prepared.payment.tradeNo, openid: prepared.payment.openid,
          amountFen: prepared.payment.amountFen, description: '龙奥直通车票', deadline: prepared.deadline });
      } catch {
        this.logger.warn('预支付结果未明；保留原单等待查询');
        await this.store.transaction(id, owner, async ctx => {
          const payment = await this.store.payment(ctx);
          if (payment?.state === 'SENDING') {
            payment.state = 'UNKNOWN';
            await this.store.savePayment(ctx, payment);
          }
        });
      }
      if (parameters) await this.store.transaction(id, owner, async ctx => {
        const payment = await this.store.payment(ctx);
        if (payment?.state === 'SENDING' && !payment.closeReason) {
          payment.parameters = parameters;
          payment.state = 'READY';
          await this.store.savePayment(ctx, payment);
        }
      });
    }
    return this.store.transaction(id, owner, async ctx => {
      const payment = await this.store.payment(ctx);
      const ready = this.resumable(ctx, payment);
      return {
        order: { ...this.store.view(ctx.order), transactionId: receiptNumber(id, payment), paymentResumable: ready },
        parameters: ready ? payment!.parameters : null,
      };
    });
  }
  // Only a saved READY cashier on an open order may be reopened; UNKNOWN/SENDING must be queried, never re-sent.
  private resumable(ctx: MoneyContext, payment: Payment | undefined) {
    return !ctx.tripSuspended && ctx.order.status === 'SUBMITTED'
      && payment?.state === 'READY' && !!payment.parameters && !payment.closeReason
      && Date.now() < Date.parse(ctx.order.reservation.paymentDeadline);
  }
  private async currentView(id: string, owner: string) {
    return this.store.readOrder(id, owner, async ctx => {
      const payment = await this.store.payment(ctx);
      return {
        ...this.store.view(ctx.order),
        transactionId: receiptNumber(id, payment),
        paymentResumable: this.resumable(ctx, payment),
      };
    });
  }
  async accept(ctx: MoneyContext, raw: unknown) {
    const p = await this.store.payment(ctx);
    if (!p) throw new ConflictException('未找到原支付意图');
    const result = paymentResult(raw, p);
    if (result.trade_state !== 'SUCCESS') return;
    const paidAt = new Date(String(result.success_time)).toISOString();
    const transactionId = String(result.transaction_id);
    if (p.state === 'PAID' || p.transactionId) {
      if (p.transactionId !== transactionId || (p.paidAt && p.paidAt !== paidAt)) {
        throw new ConflictException('收款凭证冲突');
      }
      return;
    }
    const o = ctx.order;
    const closed = ctx.tripSuspended || o.status === 'EXPIRED' || o.status === 'CANCELLED'
      || p.state === 'CLOSED' || o.inventoryStatus === 'RELEASED';
    const late = Date.parse(paidAt) >= Date.parse(o.reservation.paymentDeadline);
    p.transactionId = transactionId;
    p.paidAt = paidAt;
    delete p.parameters;
    if (closed || late) {
      const reason = closed ? 'PAID_AFTER_CLOSE' : 'LATE_PAYMENT';
      p.state = 'REVIEW';
      p.reviewReason = reason;
      o.status = 'REVIEW';
      o.paymentStatus = 'PAID';
      o.paymentReview = reason;
      await registerUnticketedRefund(this.store, ctx, p);
      await ctx.tx.query(
        'UPDATE cloud_traveller_locks SET self_locked=1 WHERE appid=$1 AND owner_id=$2',
        [ctx.appid, o.ownerId],
      );
      await this.store.event(ctx, o.ownerId, reason);
      return;
    }
    if (o.status !== 'SUBMITTED') throw new ConflictException('出票状态不一致，请核对原单');
    await this.store.reservations(ctx, 'HELD', o.reservation.seats);
    if (o.pricing.tickets.length !== o.passengers.length
      || o.pricing.tickets.reduce((sum, line) => sum + line.unitFareFen, 0) !== p.amountFen
      || (await this.store.tickets(ctx)).length) throw new ConflictException('原票价或出票状态不一致');
    await ctx.tx.query("UPDATE cloud_bus_reservations SET state='SOLD' WHERE appid=$1 AND order_id=$2",
      [ctx.appid, o.id]);
    for (const line of o.pricing.tickets) {
      await this.store.saveTicket(ctx, { id: randomUUID(), orderId: o.id, passengerId: line.passengerId,
        name: line.name, ticketType: line.ticketType, unitFareFen: line.unitFareFen,
        ...(o.manualPassengerIds?.includes(line.passengerId) ? { manualIdentityRequired: true as const } : {}),
        eligibleCompanion: line.eligibleCompanion, token: randomBytes(32).toString('hex'),
        state: 'ISSUED', issuedAt: new Date().toISOString() });
    }
    o.status = 'PAID';
    o.paymentStatus = 'PAID';
    o.inventoryStatus = 'SOLD';
    delete o.closeReason;
    delete o.paymentReview;
    p.state = 'PAID';
    delete p.reviewReason;
    await this.store.savePayment(ctx, p);
    await this.store.event(ctx, o.ownerId, 'WECHAT_PAID_TICKETS_ISSUED');
  }
  async recover(owner: string, id: string, cancel = false) {
    const before = await this.currentView(id, owner);
    if (before.status !== 'SUBMITTED') {
      await this.processLinkedRefund(before);
      return before;
    }
    const current = await this.store.transaction(id, owner, async ctx => {
      const payment = await this.store.payment(ctx);
      const o = ctx.order;
      const reason = cancel || ctx.tripSuspended
        ? 'CANCEL' : Date.now() >= Date.parse(o.reservation.paymentDeadline) ? 'EXPIRE' : undefined;
      if (o.status !== 'SUBMITTED') return undefined;
      if (!payment) {
        if (reason && o.paymentMode === 'NOT_CONNECTED' && o.paymentStatus === 'NOT_OPEN') {
          await finishUnpaidOrder(this.store, ctx, undefined, reason, 'NEVER_OPENED');
        }
        return undefined;
      }
      if (reason) {
        payment.closeReason ??= reason;
        o.closeReason = payment.closeReason;
        await this.store.savePayment(ctx, payment);
      }
      return payment;
    });
    if (current) {
      let queryingOriginal = true;
      try {
        const client = this.gateway.client();
        const account = this.gateway.account();
        if (account.appId !== current.appId || account.merchantId !== current.merchantId) {
          throw new ConflictException('支付配置与原意图不一致');
        }
        const raw = await client.query(current.tradeNo);
        queryingOriginal = false;
        const result = paymentResult(raw, current);
        const close = await this.store.transaction(id, owner, async ctx => {
          const payment = await this.store.payment(ctx);
          if (!payment) return false;
          if (result.trade_state === 'SUCCESS') {
            await this.accept(ctx, raw);
            return false;
          }
          if (ctx.order.status !== 'SUBMITTED') return false;
          if (result.trade_state === 'CLOSED') {
            await finishUnpaidOrder(this.store, ctx, payment, payment.closeReason || 'EXPIRE', 'WECHAT_CLOSED');
          } else if (result.trade_state === 'NOTPAY' && payment.closeReason
            && Date.now() >= (payment.lastCloseAttemptAt || 0) + paymentCheckIntervalMs) {
            payment.state = 'CLOSING';
            payment.lastCloseAttemptAt = Date.now();
            delete payment.reviewReason;
            delete payment.firstMissingAfterDeadlineAt;
            delete ctx.order.paymentReview;
            await this.store.savePayment(ctx, payment);
            return true;
          }
          return false;
        });
        if (close) {
          await client.close(current.tradeNo);
          const closed = paymentResult(await client.query(current.tradeNo), current);
          await this.store.transaction(id, owner, async ctx => {
            const payment = await this.store.payment(ctx);
            if (!payment) return;
            if (closed.trade_state === 'SUCCESS') await this.accept(ctx, closed);
            else if (ctx.order.status === 'SUBMITTED' && closed.trade_state === 'CLOSED') {
              await finishUnpaidOrder(this.store, ctx, payment, payment.closeReason || 'EXPIRE', 'WECHAT_CLOSED');
            }
          });
        }
      } catch (error) {
        if (queryingOriginal && error instanceof WechatPayApiError && error.status === 404 && error.code === 'ORDER_NOT_EXIST') {
          const needsReview = await this.store.transaction(id, owner, async ctx => {
            const payment = await this.store.payment(ctx);
            if (!payment || ctx.order.status !== 'SUBMITTED'
              || (!payment.closeReason && Date.now() < Date.parse(ctx.order.reservation.paymentDeadline))) return false;
            if (!payment.firstMissingAfterDeadlineAt && Date.now() >= Date.parse(ctx.order.reservation.paymentDeadline)) {
              payment.firstMissingAfterDeadlineAt = Date.now();
              await this.store.savePayment(ctx, payment);
            }
            if (payment.reviewReason !== 'ORDER_NOT_EXIST') {
              payment.state = 'REVIEW';
              payment.reviewReason = 'ORDER_NOT_EXIST';
              delete payment.parameters;
              ctx.order.paymentReview = 'ORDER_NOT_EXIST';
              await this.store.savePayment(ctx, payment);
              await this.store.event(ctx, owner, 'PAYMENT_ORDER_NOT_EXIST_REVIEW');
            }
            return true;
          });
          if (needsReview) {
            throw new ConflictException('微信未查到原支付订单，已转人工核对；座位暂时保留，请联系客服');
          }
        }
        // Only retry closing the same confirmed unpaid trade; a timeout cannot release inventory.
        this.logger.warn('支付或关单查询未完成；保留原单与座位等待核对');
      }
    }
    const order = await this.currentView(id, owner);
    await this.processLinkedRefund(order);
    return order;
  }
  async processLinkedRefund(order: { status: string; rebooking?: { sourceOrderId: string; refundId: string } }) {
    if (order.rebooking && (order.status === 'PAID' || order.status === 'REVIEW')) {
      await this.settlement.trySelf(order.rebooking.sourceOrderId, order.rebooking.refundId);
    }
  }
}
