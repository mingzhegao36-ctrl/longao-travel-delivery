import { readVisibleRefunds } from './cloud-refund-reader.js';
import { refundCustomAmountFen, ticketRefundableFen } from './cloud-refund-custom.js';
import { quoteRefundIn, refundApplicationInput, refundFeePolicy, refundTicketIds } from './cloud-refund-quote.js';
import { selfRefundEnabled } from './self-refund-policy.js';
import { ForbiddenException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Principal } from './access.js';
import { CloudTicketStore } from './cloud-ticket-store.js';
import { CloudRefundSettlementService } from './cloud-refund-settlement.service.js';
import { moneyPrincipal, record, textField } from './cloud-money-validation.js';
import type { CloudRefund, MoneyContext } from './cloud-ticket-types.js';
import { currentRefundActor, isWebRefundOwner, refundStaffCandidate } from './staff-refund-authorization.js';
import { refundReviewInput, reviewRefundIn } from './cloud-refund-review.js';
import { refundView } from './cloud-refund-attempts.js';
import { orderRefundPage } from './cloud-refund-order-page.js';
import { restoreTickets, withdrawLines, withdrawalKey } from './cloud-refund-withdrawal.js';
import { sameStaffActor } from './staff-identity.js';
import type { RefundChannel } from './refund-policy.js';

@Injectable()
export class CloudBusRefundsService {
  constructor(
    @Inject(CloudTicketStore) readonly store: CloudTicketStore,
    @Inject(CloudRefundSettlementService) readonly settlement: CloudRefundSettlementService,
  ) {}
  private async find(id: string) {
    return this.store.read(async (tx, appid) => {
      const row = (await tx.query<{ body: string }>(
        'SELECT body FROM cloud_bus_refunds WHERE appid=$1 AND id=$2', [appid, id],
      )).rows[0];
      if (!row) throw new NotFoundException('退票申请不存在');
      return this.store.open<CloudRefund>('refund', appid, id, row.body);
    });
  }
  async board(p: Principal) {
    const result = await readVisibleRefunds(this.store, p);
    return { ...result, mode: 'WECHAT_PAY', refunds: result.refunds.map(refundView) };
  }
  async detail(p: Principal, id: string) {
    const { refunds } = await readVisibleRefunds(this.store, p, id);
    return { refund: refundView(refunds[0]), events: [] };
  }
  async result(p: Principal, key: string) {
    const owner = moneyPrincipal(p, 'USER', 'own.support');
    return this.store.read(async (tx, appid) => {
      const row = (await tx.query<{ id: string; body: string }>(
        'SELECT id,body FROM cloud_bus_refunds WHERE appid=$1 AND owner_id=$2 AND request_key=$3', [appid, owner, key],
      )).rows[0];
      return { refund: row ? refundView(this.store.open<CloudRefund>('refund', appid, row.id, row.body)) : null };
    });
  }
  // Management application remains a customer-owned refund, with a distinct
  // employee applicant. It does not create a synthetic customer identity.
  private async applicant(p: Principal, ctx: MoneyContext) {
    if (p.staff?.source === 'WEB_STAFF') {
      const current = await currentRefundActor(ctx, p, 'admin.refunds.apply');
      const { actor } = current;
      if (await sameStaffActor(ctx.tx, ctx.appid, ctx.order.ownerId, actor)) {
        throw new ForbiddenException('不能为本人订单代客申请退款，请使用乘客端');
      }
      return current;
    }
    return { principal: p, actor: moneyPrincipal(p, 'USER', 'own.support') };
  }
  private applicationOwner(p: Principal) {
    if (p.staff?.source === 'WEB_STAFF') {
      refundStaffCandidate(p, 'admin.refunds.apply');
      return undefined;
    }
    return moneyPrincipal(p, 'USER', 'own.support');
  }
  async selection(p: Principal, id: string, cursor?: string) {
    const owner = moneyPrincipal(p, 'USER', 'own.support');
    return this.store.readOrder(id, owner, async ctx => ({ orderId: id, mode: 'WECHAT_PAY',
      ...await orderRefundPage(this.store, ctx, cursor),
      tripSuspended: !!ctx.tripSuspended,
      routeName: ctx.order.selection.routeName, originDepartureAt: ctx.order.selection.originDepartureAt,
      departureAt: ctx.order.selection.departureAt,
      serverTime: new Date().toISOString(),
      tickets: (await this.store.tickets(ctx)).map(t => {
        const paidFen = ticketRefundableFen(t);
        return {
          id: t.id, nameMasked: Array.from(t.name)[0] + '**', ticketType: t.ticketType, paidFen, state: t.state,
          available: Date.now() < Date.parse(ctx.order.selection.departureAt) && !ctx.tripSuspended && t.state === 'ISSUED' && paidFen > 0,
        };
      }),
    }));
  }
  private ids(input: unknown) {
    return refundTicketIds(input);
  }
  private feePolicy(input: unknown) {
    return refundFeePolicy(input);
  }
  private async authorizeFeePolicy(
    p: Principal,
    ctx: MoneyContext,
    policy: string,
    current: Awaited<ReturnType<typeof currentRefundActor>>,
  ) {
    if (policy === 'STANDARD') return;
    if (p.staff?.source !== 'WEB_STAFF') {
      throw new ForbiddenException(policy === 'ADMIN_FULL' ? '仅管理员可免除退款手续费' : '仅指定管理员可自定义退款金额');
    }
    const { principal, actor } = current;
    if (!isWebRefundOwner(principal)) {
      throw new ForbiddenException(policy === 'ADMIN_FULL' ? '无免手续费退款权限' : '无自定义退款金额权限');
    }
    if (await sameStaffActor(ctx.tx, ctx.appid, ctx.order.ownerId, actor)) {
      throw new ForbiddenException(policy === 'ADMIN_FULL' ? '不能为本人订单办理免手续费退款' : '不能为本人订单自定义退款金额');
    }
  }
  async quoteIn(
    ctx: MoneyContext,
    ids: string[],
    feePolicy: 'STANDARD' | 'ADMIN_FULL' | 'ADMIN_CUSTOM' = 'STANDARD',
    channel: RefundChannel = 'PASSENGER',
    customAmountFen?: number,
  ) {
    return quoteRefundIn(this.store, ctx, ids, feePolicy, channel, customAmountFen);
  }
  quote(p: Principal, id: string, input: unknown) {
    const owner = this.applicationOwner(p);
    const policy = this.feePolicy(input);
    if (owner === undefined) {
      return this.store.transaction(id, undefined, async ctx => {
        const current = await this.applicant(p, ctx);
        await this.authorizeFeePolicy(p, ctx, policy, current);
        const amount = refundCustomAmountFen(input, policy === 'ADMIN_CUSTOM');
        return this.quoteIn(ctx, this.ids(input), policy, 'WEB_STAFF', amount);
      });
    }
    return this.store.readOrder(id, owner, async ctx => {
      await this.authorizeFeePolicy(p, ctx, policy, { principal: p, actor: owner });
      refundCustomAmountFen(input, false);
      return this.quoteIn(ctx, this.ids(input), policy);
    });
  }
  private applicationInput(id: string, input: unknown) {
    return refundApplicationInput(id, input);
  }
  async apply(p: Principal, id: string, input: unknown) {
    const owner = this.applicationOwner(p);
    this.applicationInput(id, input);
    const applied = await this.store.transaction(id, owner, ctx => this.applyIn(ctx, p, input));
    if (owner !== undefined && applied.state === 'PENDING') {
      return this.settlement.trySelf(id, applied.id);
    }
    return applied;
  }
  async applyIn(ctx: MoneyContext, p: Principal, input: unknown) {
    const id = ctx.order.id;
    const owner = this.applicationOwner(p);
    const { data, requestKey, ids, reason, payloadHash, customAmountFen } = this.applicationInput(id, input);
    const current = await this.applicant(p, ctx);
    const { actor } = current;
    const feePolicy = this.feePolicy(input);
    await this.authorizeFeePolicy(p, ctx, feePolicy, current);
    const customer = ctx.order.ownerId;
    const prior = (await ctx.tx.query<{
      id: string;
      body: string;
      payload_hash: string;
    }>(
      'SELECT id,body,payload_hash FROM cloud_bus_refunds WHERE appid=$1 AND owner_id=$2 AND request_key=$3',
      [ctx.appid, customer, requestKey],
    )).rows[0];
    if (prior) {
      if (prior.payload_hash !== payloadHash)
        throw new ConflictException('请求标识内容冲突');
      const saved = this.store.open<CloudRefund>('refund', ctx.appid, prior.id, prior.body);
      if ((saved.requestedBy || saved.ownerId) !== actor)
        throw new ConflictException('申请操作人不一致');
      return refundView(saved);
    }
    const channel = owner === undefined ? 'WEB_STAFF' : 'PASSENGER';
    const quote = await this.quoteIn(ctx, ids, feePolicy, channel, customAmountFen);
    if (data.priceToken !== quote.priceToken)
      throw new ConflictException('退票报价已变化，请重新核对');
    const r: CloudRefund = { id: randomUUID(), orderId: id, ownerId: customer, requestKey, payloadHash,
      version: 1, state: quote.needsCoordination ? 'COORDINATION' : 'PENDING', lines: quote.lines,
      amountFen: quote.amountFen, feeFen: quote.feeFen, reason, createdAt: new Date().toISOString(), mode: 'WECHAT_PAY' };
    if (feePolicy !== 'STANDARD') r.feePolicy = feePolicy;
    if (owner === undefined) r.requestedBy = actor;
    else if (!quote.needsCoordination && selfRefundEnabled()) r.selfService = true;
    for (const ticket of await this.store.tickets(ctx)) {
      if (ids.includes(ticket.id)) {
        ticket.state = 'REFUND_PENDING';
        await this.store.saveTicket(ctx, ticket);
      }
    }
    await this.store.saveRefund(ctx, r);
    await this.store.event(ctx, actor, 'REFUND_APPLIED');
    if (feePolicy === 'ADMIN_FULL') await this.store.event(ctx, actor, 'REFUND_FEE_WAIVED_APPLIED');
    if (feePolicy === 'ADMIN_CUSTOM') await this.store.event(ctx, actor, 'REFUND_CUSTOM_AMOUNT_APPLIED');
    return refundView(r);
  }
  async review(p: Principal, id: string, input: unknown) {
    refundStaffCandidate(p, 'admin.refunds.review');
    const { data, reason } = refundReviewInput(input);
    const before = await this.find(id);
    return this.store.transaction(before.orderId, undefined, ctx =>
      reviewRefundIn(this.store, ctx, p, id, data, reason));
  }
  async withdraw(p: Principal, id: string, input: unknown) {
    const owner = moneyPrincipal(p, 'USER', 'own.support');
    const before = await this.find(id);
    return this.store.transaction(before.orderId, owner, async ctx => {
      const r = await this.store.refund(ctx, id);
      if (r.state === 'WITHDRAWN') return refundView(r);
      if (r.version !== record(input).version || !['PENDING', 'COORDINATION'].includes(r.state)) {
        throw new ConflictException('当前申请不可撤回');
      }
      if (r.kind || ctx.tripSuspended) throw new ConflictException('当前退款由公司统一处理');
      await restoreTickets(this.store, ctx, r, r.lines);
      r.state = 'WITHDRAWN';
      r.version += 1;
      await this.store.saveRefund(ctx, r);
      await this.store.event(ctx, owner, 'REFUND_WITHDRAWN');
      return refundView(r);
    });
  }
  execute(p: Principal, id: string, input: unknown) { return this.settlement.execute(p, id, input); }
  accept(ctx: MoneyContext, id: string, raw: unknown, source: 'RESPONSE' | 'NOTIFICATION' = 'RESPONSE') {
    return this.settlement.accept(ctx, id, raw, source);
  }
  reconcile(r: CloudRefund) { return this.settlement.reconcile(r); }
  recover(p: Principal, id: string) { return this.settlement.recover(p, id); }
  async withdrawTickets(p: Principal, id: string, input: unknown) {
    const owner = moneyPrincipal(p, 'USER', 'own.support');
    const data = record(input);
    const ids = this.ids(data);
    const key = withdrawalKey(data.requestKey);
    const before = await this.find(id);
    return this.store.transaction(before.orderId, owner, async ctx => {
      const r = await this.store.refund(ctx, id);
      await withdrawLines(this.store, ctx, r, ids, key, data.version);
      return refundView(r);
    });
  }
  async withdrawalResult(p: Principal, requestKey: string, id?: string) {
    const owner = moneyPrincipal(p, 'USER', 'own.support');
    const key = withdrawalKey(requestKey);
    if (!id) return { refund: null, withdrawal: null };
    const r = await this.find(id);
    if (r.ownerId !== owner) throw new NotFoundException('退票申请不存在');
    const entry = r.withdrawals?.find(change => change.key === key);
    return { refund: refundView(r), withdrawal: entry ? {
      ticketIds: entry.ticketIds, version: entry.version, withdrawnAt: entry.withdrawnAt,
    } : null };
  }
  simulateSuccess() { throw new ConflictException('云端禁止模拟退款成功'); }
}
