import { tradeNumber } from './cloud-order-numbers.js';
import { ticketRefundableFen } from './cloud-refund-custom.js';
import { CloudBusIncidentService } from './cloud-bus-incident.service.js';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Principal } from './access.js';
import type { AdminRequest } from './admin-http.js';
import { CloudTicketStore, digest } from './cloud-ticket-store.js';
import { CloudRefundSettlementService } from './cloud-refund-settlement.service.js';
import { currentRefundActor, refundExecutor } from './staff-refund-authorization.js';
import { sameStaffActor } from './staff-identity.js';
import { moneyPrincipal, record, textField } from './cloud-money-validation.js';
import { aftersalesKey, careRecord, requireAftersales, saveCare } from './cloud-aftersales-store.js';
import { careNotice, careRule, type CloudCare, type CloudIncident } from './cloud-aftersales-types.js';
import type { CloudRefund, MoneyContext } from './cloud-ticket-types.js';

@Injectable()
export class CloudBusCareService {
  constructor(
    private readonly store: CloudTicketStore,
    private readonly settlement: CloudRefundSettlementService,
    private readonly incidents: CloudBusIncidentService,
  ) {}
  incident(p: Principal, value: unknown) { return this.incidents.incident(p, value); }
  private async staff(ctx: MoneyContext, p: Principal, permission: string) {
    const { actor } = await currentRefundActor(ctx, p, permission);
    if (await sameStaffActor(ctx.tx, ctx.appid, ctx.order.ownerId, actor)) {
      throw new ConflictException('不能办理本人购票订单的售后提案或退款');
    }
    return actor;
  }
  private async readable(ctx: MoneyContext, p: Principal) {
    if (p.role === 'USER') {
      if (moneyPrincipal(p, 'USER', 'own.support') !== ctx.order.ownerId) throw new NotFoundException('售后方案不存在');
      return;
    }
    await currentRefundActor(ctx, p, p.identity.permissions.includes('admin.support')
      ? 'admin.support' : 'admin.refunds.execute');
  }
  private view(r: CloudCare) {
    const { ownerId, payloadHash, requestKey, evidence, lines, events, ...out } = r;
    return {
      ...out, notice: careNotice, localSimulation: false,
      modeLabel: r.mode === 'CONTINUE' ? '继续服务并退还部分票款' : '终止剩余服务并退还余款',
    };
  }
  private async find(id: string) {
    return this.store.read(async (tx, appid) => {
      const row = (await tx.query<{ order_id: string }>(
        'SELECT order_id FROM cloud_bus_care WHERE appid=$1 AND id=$2', [appid, id],
      )).rows[0];
      if (!row) throw new NotFoundException('售后方案不存在');
      return row.order_id;
    });
  }
  private async eligible(ctx: MoneyContext, incidentId: string, held = false) {
    const o = ctx.order;
    const payment = await this.store.payment(ctx);
    if (o.status !== 'PAID' || o.inventoryStatus !== 'SOLD' || payment?.state !== 'PAID'
      || !payment.transactionId || payment.amountFen !== o.amountDueFen || o.suspension
      || Date.now() < Date.parse(o.selection.departureAt)) {
      throw new ConflictException('仅已发车且收款座位已核对的订单可办理途中售后');
    }
    const row = (await ctx.tx.query<{ body: string }>(
      'SELECT body FROM cloud_bus_incidents WHERE appid=$1 AND id=$2 AND trip_id=$3',
      [ctx.appid, incidentId, o.selection.tripId],
    )).rows[0];
    const incident = row && this.store.open<CloudIncident>('incident', ctx.appid, incidentId, row.body);
    if (!incident?.orderIds.includes(o.id)) throw new ConflictException('运行异常未关联本订单');
    const tickets = (await this.store.tickets(ctx)).filter(t => t.state !== 'REFUNDED');
    if (!tickets.length || tickets.some(t => held ? t.state !== 'CARE_PENDING' : !['ISSUED', 'CHECKED_IN'].includes(t.state))) {
      throw new ConflictException('票券存在其他售后占用');
    }
    const balances = tickets.map(ticketRefundableFen);
    await this.store.reservations(ctx, 'SOLD', o.reservation.seats - (o.refundedSeats || 0));
    return { tickets, balances, remainingFen: balances.reduce((sum, n) => sum + n, 0) };
  }
  async board(p: Principal) {
    requireAftersales(this.store);
    const own = p.role === 'USER';
    if (own) moneyPrincipal(p, 'USER', 'own.support');
    else if (!p.identity.permissions.some(permission => ['admin.support', 'admin.refunds.execute'].includes(permission))) {
      throw new NotFoundException('无异常售后权限');
    }
    return this.store.read(async (tx, appid) => {
      const rows = (await tx.query<{ id: string; order_id: string; body: string }>(
        'SELECT id,order_id,body FROM cloud_bus_care WHERE appid=$1' + (own ? ' AND owner_id=$2' : '')
          + ' ORDER BY updated_ms DESC,id DESC',
        own ? [appid, p.identity.id] : [appid],
      )).rows;
      const records = [];
      for (const row of rows) {
        const order = await this.store.loadOrder(tx, appid, row.order_id);
        try { await this.readable({ tx, appid, order }, p); }
        catch (error) {
          if (error instanceof ForbiddenException || error instanceof NotFoundException) continue;
          throw error;
        }
        records.push(this.view(this.store.open<CloudCare>('care', appid, row.id, row.body)));
      }
      const canPropose = !own && p.identity.permissions.includes('admin.support');
      const candidates = [];
      if (canPropose) {
        const incidents = (await tx.query<{ id: string; body: string }>(
          'SELECT id,body FROM cloud_bus_incidents WHERE appid=$1 ORDER BY created_ms DESC', [appid],
        )).rows;
        for (const row of incidents) {
          const incident = this.store.open<CloudIncident>('incident', appid, row.id, row.body);
          for (const id of incident.orderIds) {
            const order = await this.store.loadOrder(tx, appid, id);
            const ctx = { tx, appid, order };
            try { await this.staff(ctx, p, 'admin.support'); }
            catch (error) {
              if (error instanceof ForbiddenException || error instanceof ConflictException) continue;
              throw error;
            }
            const exists = (await tx.query(
              "SELECT id FROM cloud_bus_care WHERE appid=$1 AND order_id=$2 AND state<>'REJECTED'", [appid, id],
            )).rows.length;
            if (exists) continue;
            try {
              const eligible = await this.eligible(ctx, incident.id);
              candidates.push({ orderId: id, incidentId: incident.id, orderNo: tradeNumber(order.id),
                routeName: order.selection.routeName, remainingFen: eligible.remainingFen });
            } catch (error) {
              if (!(error instanceof ConflictException)) throw error;
            }
          }
        }
      }
      return { records, candidates, canPropose, canDecide: own,
        canExecute: !own && p.identity.permissions.includes('admin.refunds.execute'), notice: careNotice };
    });
  }
  async propose(p: Principal, value: unknown) {
    requireAftersales(this.store);
    const data = record(value);
    const orderId = textField(data.orderId, 36);
    const incidentId = textField(data.incidentId, 36);
    const key = aftersalesKey(data.requestKey);
    const reason = textField(data.reason, 300);
    const evidence = textField(data.evidence, 600);
    const amount = data.amountFen;
    if (!Number.isSafeInteger(amount) || Number(amount) < 0 || !['CONTINUE', 'TERMINATE'].includes(String(data.mode))) {
      throw new BadRequestException('方案或金额无效');
    }
    const hash = digest({ orderId, incidentId, reason, evidence, amount, mode: data.mode });
    return this.store.transaction(orderId, undefined, async ctx => {
      const actor = await this.staff(ctx, p, 'admin.support');
      const prior = (await ctx.tx.query<{ id: string; body: string }>(
        'SELECT id,body FROM cloud_bus_care WHERE appid=$1 AND actor_id=$2 AND request_key=$3',
        [ctx.appid, actor, key],
      )).rows[0];
      if (prior) {
        const saved = this.store.open<CloudCare>('care', ctx.appid, prior.id, prior.body);
        if (saved.payloadHash !== hash) throw new ConflictException('请求标识内容冲突');
        return this.view(saved);
      }
      const existing = (await ctx.tx.query(
        "SELECT id FROM cloud_bus_care WHERE appid=$1 AND order_id=$2 AND state<>'REJECTED'", [ctx.appid, orderId],
      )).rows;
      if (existing.length) throw new ConflictException('本单已有售后方案，请核对原记录');
      const { tickets, balances, remainingFen } = await this.eligible(ctx, incidentId);
      const amountFen = Number(amount);
      if (amountFen > remainingFen || (data.mode === 'TERMINATE' && amountFen !== remainingFen)
        || (data.mode === 'CONTINUE' && remainingFen > 0 && amountFen === remainingFen)) {
        throw new ConflictException('继续服务退部分余款，终止服务须退全部余款');
      }
      const parts = balances.map(balance => remainingFen
        ? Number(BigInt(amountFen) * BigInt(balance) / BigInt(remainingFen)) : 0);
      let left = amountFen - parts.reduce((sum, n) => sum + n, 0);
      for (let i = 0; left > 0; i = (i + 1) % parts.length) {
        if (parts[i] < balances[i]) { parts[i] += 1; left -= 1; }
      }
      const at = new Date().toISOString();
      const care: CloudCare = {
        id: randomUUID(), orderId, ownerId: ctx.order.ownerId, incidentId, proposedBy: actor,
        requestKey: key, payloadHash: hash, state: 'PROPOSED', version: 0, amountFen, reason, evidence,
        mode: data.mode as CloudCare['mode'], createdAt: at, updatedAt: at, ruleVersion: careRule, events: [],
        lines: tickets.map((t, i) => ({
          ticketId: t.id, amountFen: parts[i], baselineFen: balances[i], previousState: t.state,
        })),
      };
      for (const ticket of tickets) {
        ticket.state = 'CARE_PENDING';
        await this.store.saveTicket(ctx, ticket);
      }
      await saveCare(this.store, ctx, care, actor, 'PROPOSED');
      return this.view(care);
    });
  }
  async decide(p: Principal, id: string, value: unknown) {
    const owner = moneyPrincipal(p, 'USER', 'own.support');
    const data = record(value);
    if (typeof data.accept !== 'boolean') throw new BadRequestException('请选择同意或拒绝');
    const orderId = await this.find(id);
    return this.store.transaction(orderId, owner, async ctx => {
      const care = await careRecord(this.store, ctx, id);
      if ((care.state === 'ACCEPTED' && data.accept) || (care.state === 'REJECTED' && !data.accept)) return this.view(care);
      if (care.state !== 'PROPOSED' || care.version !== data.version) throw new ConflictException('方案已变化，请刷新');
      if (!data.accept) {
        const tickets = await this.store.tickets(ctx);
        for (const line of care.lines) {
          const ticket = tickets.find(t => t.id === line.ticketId);
          if (!ticket || ticket.state !== 'CARE_PENDING') throw new ConflictException('原票状态已变化');
          ticket.state = line.previousState;
          await this.store.saveTicket(ctx, ticket);
        }
      }
      care.state = data.accept ? 'ACCEPTED' : 'REJECTED';
      await saveCare(this.store, ctx, care, owner, care.state);
      return this.view(care);
    });
  }
  async detail(p: Principal, id: string) {
    const orderId = await this.find(id);
    return this.store.readOrder(orderId, p.role === 'USER' ? p.identity.id : undefined, async ctx => {
      await this.readable(ctx, p);
      const care = await careRecord(this.store, ctx, id);
      return { record: this.view(care), events: care.events };
    });
  }
  async execute(p: Principal, id: string, value: unknown, req?: AdminRequest) {
    const data = record(value);
    const orderId = await this.find(id);
    const refundId = await this.store.transaction(orderId, undefined, async ctx => {
      const actor = await this.staff(ctx, p, 'admin.refunds.execute');
      const care = await careRecord(this.store, ctx, id);
      if (care.refundId && ['PROCESSING', 'SUCCEEDED'].includes(care.state)) return care.refundId;
      if (data.amountFen !== undefined && data.amountFen !== care.amountFen) throw new ConflictException('请重新核对退款金额');
      if (care.state !== 'ACCEPTED' || care.version !== data.version) throw new ConflictException('须本人确认当前方案后执行');
      const eligible = await this.eligible(ctx, care.incidentId, true);
      if (eligible.tickets.length !== care.lines.length || care.lines.some(line =>
        !eligible.tickets.some((t, i) => t.id === line.ticketId && eligible.balances[i] === line.baselineFen))) {
        throw new ConflictException('原票或余款已变化');
      }
      const refund: CloudRefund = {
        id: randomUUID(), kind: 'JOURNEY_CARE', careId: id, orderId, ownerId: care.ownerId,
        requestKey: 'care_refund_' + id, payloadHash: digest([id, care.version, care.amountFen]),
        version: 1, state: 'APPROVED', reviewedBy: care.proposedBy,
        amountFen: care.amountFen, feeFen: 0, reason: care.reason, createdAt: new Date().toISOString(), mode: 'WECHAT_PAY',
        lines: care.lines.map(line => {
          const ticket = eligible.tickets.find(t => t.id === line.ticketId)!;
          return { ticketId: line.ticketId, nameMasked: Array.from(ticket.name)[0] + '**',
            paidFen: ticket.unitFareFen, feeFen: 0, refundFen: line.amountFen, rate: 0, appliedAt: care.createdAt };
        }),
      };
      await refundExecutor(ctx, p, refund, false, req);
      care.refundId = refund.id;
      care.state = 'PROCESSING';
      await this.store.saveRefund(ctx, refund);
      await saveCare(this.store, ctx, care, actor, 'EXECUTION_READY');
      return refund.id;
    });
    const version = await this.store.readOrder(orderId, undefined,
      async ctx => (await this.store.refund(ctx, refundId)).version);
    await this.settlement.execute(p, refundId, { version, amountFen: (await this.detail(p, id)).record.amountFen }, false, req);
    return this.detail(p, id);
  }
  async recover(p: Principal, id: string) {
    const detail = await this.detail(p, id);
    if (detail.record.refundId) await this.settlement.recover(p, detail.record.refundId);
    return this.detail(p, id);
  }
}
