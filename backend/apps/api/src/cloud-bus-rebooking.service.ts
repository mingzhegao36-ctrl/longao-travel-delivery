import { tradeNumber } from './cloud-order-numbers.js';
import { rebookingUnavailable } from './rebooking-policy.js';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Principal } from './access.js';
import { CloudTicketStore, digest } from './cloud-ticket-store.js';
import { CloudBusOrdersService } from './cloud-bus-orders.service.js';
import { CloudBusPaymentsService } from './cloud-bus-payments.service.js';
import { CloudBusRefundsService } from './cloud-bus-refunds.service.js';
import { CloudTravellersService } from './cloud-travellers.service.js';
import { moneyPrincipal, record, textField } from './cloud-money-validation.js';
import { aftersalesKey, requireAftersales, saveRebooking } from './cloud-aftersales-store.js';
import { rebookingNotice, rebookingRule, type CloudRebooking } from './cloud-aftersales-types.js';
import type { MoneyContext } from './cloud-ticket-types.js';
import type { Route, Station, Trip } from './catalog.service.js';
import { pricePassengers } from './bus-pricing.js';
import { requireVerifiedPassengers } from './identity-verification-store.js';
import { restoreTickets } from './cloud-refund-withdrawal.js';
import { mayCreateBusOrder } from './bus-booking-access.js';

type Items = { kind: 'stations' | 'routes' | 'trips'; body: Route | Station | Trip }[];
@Injectable()
export class CloudBusRebookingService {
  constructor(
    private readonly store: CloudTicketStore,
    private readonly orders: CloudBusOrdersService,
    private readonly payments: CloudBusPaymentsService,
    private readonly refunds: CloudBusRefundsService,
    private readonly travellers: CloudTravellersService,
  ) {}
  private owner(p: Principal) {
    moneyPrincipal(p, 'USER', 'own.support');
    return moneyPrincipal(p, 'USER', 'own.orders');
  }
  private async read(ctx: MoneyContext, id: string) {
    const row = (await ctx.tx.query<{ body: string }>(
      'SELECT body FROM cloud_bus_rebookings WHERE appid=$1 AND id=$2 AND owner_id=$3',
      [ctx.appid, id, ctx.order.ownerId],
    )).rows[0];
    if (!row) throw new NotFoundException('改签记录不存在');
    return this.store.open<CloudRebooking>('rebooking', ctx.appid, id, row.body);
  }
  private async find(owner: string, id: string) {
    return this.store.read(async (tx, appid) => {
      const row = (await tx.query<{ source_order_id: string }>(
        'SELECT source_order_id FROM cloud_bus_rebookings WHERE appid=$1 AND id=$2 AND owner_id=$3',
        [appid, id, owner],
      )).rows[0];
      if (!row) throw new NotFoundException('改签记录不存在');
      const order = await this.store.loadOrder(tx, appid, row.source_order_id, owner);
      return this.read({ tx, appid, order }, id);
    });
  }
  async view(ctx: MoneyContext, r: CloudRebooking) {
    const target = await this.store.loadOrder(ctx.tx, ctx.appid, r.targetOrderId, r.ownerId);
    const refund = await this.store.refund(ctx, r.refundId);
    const payment = await this.store.payment({ ...ctx, order: target });
    const paid = target.status === 'PAID' && target.inventoryStatus === 'SOLD'
      && payment?.state === 'PAID' && !!payment.transactionId;
    const closed = target.paymentStatus === 'CLOSED' && target.inventoryStatus === 'RELEASED';
    const state = paid && refund.state === 'SUCCEEDED' ? 'COMPLETED'
      : closed && refund.state === 'WITHDRAWN' ? 'CANCELLED'
        : paid && ['PENDING', 'COORDINATION', 'APPROVED', 'PROCESSING'].includes(refund.state) ? 'REFUND_PENDING' : !closed && target.status === 'SUBMITTED' ? 'AWAITING_PAYMENT' : 'COORDINATION';
    const { ownerId, requestKey, payloadHash, ...body } = r;
    return {
      ...body, state, targetOrderNo: tradeNumber(target.id), targetStatus: target.status,
      targetDepartureAt: target.selection.departureAt, refundState: refund.state,
      canCancel: !paid && ['PENDING', 'COORDINATION', 'APPROVED'].includes(refund.state),
      notice: rebookingNotice, mode: 'WECHAT_PAY',
    };
  }
  private async source(ctx: MoneyContext) {
    const order = ctx.order;
    if (order.suspension) throw new ConflictException('班次已停运，请办理停运退款');
    if (order.rebooking) throw new ConflictException('此订单已属于一次改签链，请联系客服');
    const rows = (await ctx.tx.query<{ id: string; body: string }>(
      'SELECT id,body FROM cloud_bus_rebookings WHERE appid=$1 AND source_order_id=$2',
      [ctx.appid, order.id],
    )).rows;
    for (const row of rows) {
      if ((await this.view(ctx, this.store.open<CloudRebooking>('rebooking', ctx.appid, row.id, row.body))).state !== 'CANCELLED') {
        throw new ConflictException('已有改签记录，请先核对原结果');
      }
    }
    const tickets = (await this.store.tickets(ctx)).filter(t => t.state !== 'REFUNDED');
    if (!tickets.length) throw new ConflictException('没有可改签票券');
    const people = await this.travellers.readPeople(ctx.tx, ctx.appid, order.ownerId);
    const selected = tickets.map(ticket => {
      const current = people.find(person => person.id === ticket.passengerId);
      const original = order.passengers.find(person => person.id === ticket.passengerId);
      const fields = ['name', 'documentType', 'documentNumber', 'birthDate'] as const;
      if (!current || !original || fields.some(field => current[field] !== original[field])) {
        throw new ConflictException('常用乘客与原票资料不一致，请先核对');
      }
      return current;
    });
    await requireVerifiedPassengers(ctx.tx, ctx.appid, order.ownerId, selected);
    const ids = tickets.map(t => t.id).sort();
    const refund = await this.refunds.quoteIn(ctx, ids);
    return { selected, ids, refund, refs: selected.map(person => ({ id: person.id, version: person.version })) };
  }
  private async calculation(ctx: MoneyContext, items: Items, value: unknown) {
    const input = record(value);
    const tripId = textField(input.tripId, 36);
    const source = await this.source(ctx);
    if (tripId === ctx.order.selection.tripId) throw new BadRequestException('请选择另一个班次');
    const selection = await this.store.catalog.orderSelection(ctx.tx, ctx.appid, items,
      tripId, ctx.order.selection.from.id, ctx.order.selection.to.id);
    if (selection.routeId !== ctx.order.selection.routeId) throw new ConflictException('仅支持同线路同区间改签');
    const route = items.find(item => item.kind === 'routes' && item.body.id === selection.routeId)?.body as Route;
    const stations = items.filter(item => item.kind === 'stations').map(item => item.body as Station);
    if (!mayCreateBusOrder(ctx.order.ownerId, route, stations)) throw new ConflictException('目标线路尚未开放预订');
    const price = pricePassengers(source.selected, selection.departureAt.slice(0, 10), selection.referenceFareFen);
    if (price.seatCount > selection.remaining || price.totalFen <= 0) throw new ConflictException('目标班次余票或票价无效');
    const target = {
      tripId, fromId: selection.from.id, toId: selection.to.id, selectionVersion: selection.selectionVersion,
      passengerRefs: source.refs, contact: ctx.order.contact, acknowledged: true,
    };
    const quoteToken = digest({ rule: rebookingRule, id: ctx.order.id, target, price, original: source.refund.priceToken });
    return {
      source, target, public: {
        quoteToken, newFareFen: price.totalFen, refundFen: source.refund.amountFen, feeFen: source.refund.feeFen,
        netAdditionalFen: price.totalFen - source.refund.amountFen, departureAt: selection.departureAt,
        passengerCount: price.seatCount, ruleVersion: rebookingRule, notice: rebookingNotice,
      },
    };
  }
  async context(p: Principal, id: string) {
    requireAftersales(this.store);
    const owner = this.owner(p);
    return this.store.readOrder(id, owner, async ctx => {
      const { tx, appid } = ctx;
      const rows = (await tx.query<{ id: string; body: string }>(
        'SELECT id,body FROM cloud_bus_rebookings WHERE appid=$1 AND owner_id=$2'
        + ' AND (source_order_id=$3 OR target_order_id=$3)', [appid, owner, id],
      )).rows;
      const records = [];
      for (const row of rows) {
        const record = this.store.open<CloudRebooking>('rebooking', appid, row.id, row.body);
        const order = await this.store.loadOrder(tx, appid, record.sourceOrderId, owner);
        records.push(await this.view({ tx, appid, order }, record));
      }
      return { records, candidates: [], unavailable: rebookingUnavailable,
        notice: rebookingUnavailable, ruleVersion: rebookingRule };
    });
  }
  async quote(_p: Principal, _id: string, _value: unknown): Promise<never> {
    throw new ConflictException(rebookingUnavailable);
  }
  async create(_p: Principal, _id: string, _value: unknown): Promise<never> {
    throw new ConflictException(rebookingUnavailable);
  }
  async detail(p: Principal, id: string) {
    const owner = this.owner(p);
    const r = await this.find(owner, id);
    return this.store.readOrder(r.sourceOrderId, owner, ctx => this.view(ctx, r));
  }
  async result(p: Principal, key: string) {
    const owner = this.owner(p);
    aftersalesKey(key);
    return this.store.read(async (tx, appid) => {
      const row = (await tx.query<{ id: string }>(
        'SELECT id FROM cloud_bus_rebookings WHERE appid=$1 AND owner_id=$2 AND request_key=$3', [appid, owner, key],
      )).rows[0];
      return { record: row ? await this.detail(p, row.id) : null };
    });
  }
  async recover(p: Principal, id: string, cancel = false) {
    return this.recoverOrder(this.owner(p), id, cancel);
  }
  async recoverOrder(owner: string, id: string, cancel = false) {
    const r = await this.find(owner, id);
    if (cancel) {
      const current = await this.store.readOrder(r.sourceOrderId, owner, ctx => this.view(ctx, r));
      if (current.state === 'CANCELLED') return current;
      if (!current.canCancel) throw new ConflictException('新票已付款或退款已执行，请核对原记录');
    }
    await this.payments.recover(owner, r.targetOrderId, cancel);
    return this.store.transaction(r.sourceOrderId, owner, async ctx => {
      const current = await this.read(ctx, id);
      const target = await this.store.loadOrder(ctx.tx, ctx.appid, current.targetOrderId, owner);
      const refund = await this.store.refund(ctx, current.refundId);
      if (target.paymentStatus === 'CLOSED' && target.inventoryStatus === 'RELEASED'
        && ['PENDING', 'COORDINATION', 'APPROVED'].includes(refund.state)) {
        await restoreTickets(this.store, ctx, refund, refund.lines);
        refund.state = 'WITHDRAWN';
        refund.version += 1;
        await this.store.saveRefund(ctx, refund);
        await this.store.event(ctx, owner, 'REBOOK_CANCELLED');
      }
      const view = await this.view(ctx, current);
      current.state = view.state;
      await saveRebooking(this.store, ctx, current);
      return view;
    });
  }
}
