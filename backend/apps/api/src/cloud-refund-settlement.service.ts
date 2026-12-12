import { requireRefundBudget } from './cloud-refund-budget.js';
import { readFeeEvidence, verifyFeeEvidence } from './cloud-fee-return.js';
import { reconcileFeeLedger } from './cloud-fee-return-policy.js';
import { readVisibleRefunds } from './cloud-refund-reader.js';
import { checkedPayment, prepareSelfRefund } from './cloud-self-refund.js';
import { ConflictException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { WechatPayApiError } from './wechat-pay-client.js';
import type { Principal } from './access.js';
import { CloudTicketStore, tradeNumber } from './cloud-ticket-store.js';
import { CloudWechatGateway } from './cloud-wechat-gateway.js';
import { record, textField } from './cloud-money-validation.js';
import type { CloudRefund, MoneyContext } from './cloud-ticket-types.js';
import { refundTestScope } from './cloud-refund-test-policy.js';
import { isWebRefundOwner, refundExecutor, refundStaffCandidate } from './staff-refund-authorization.js';
import type { AdminRequest } from './admin-http.js';
import { attemptNumber, checkReplacement, receipt, refundView, replaceAttempt } from './cloud-refund-attempts.js';
import { acceptsPayment, coordinated, settleClaims } from './cloud-refund-claims.js';
import { orderRefunds, syncSuspensionRefunds } from './cloud-trip-suspension-orders.js';
import { audit } from './admin-session.js';

@Injectable()
export class CloudRefundSettlementService {
  private readonly logger = new Logger(CloudRefundSettlementService.name);
  constructor(
    @Inject(CloudTicketStore) readonly store: CloudTicketStore,
    @Inject(CloudWechatGateway) readonly gateway: CloudWechatGateway,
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
  private checkResumable(r: CloudRefund, version: unknown, amountFen: unknown) {
    if (amountFen !== r.amountFen || version !== r.version || r.state !== 'PROCESSING' || !r.executedBy || !r.missingAt
      || r.refundId || !Number.isSafeInteger(r.amountFen) || r.amountFen <= 0) {
      throw new ConflictException('请先查询并确认原退款未受理，再核对最新版本');
    }
    if (Date.now() < (r.lastSubmittedAt ?? r.missingAt) + 60000) {
      throw new ConflictException('请在上次发送或首次核对一分钟后再恢复原单');
    }
  }
  async execute(p: Principal, id: string, input: unknown, resume: boolean | 'replace' = false, req?: AdminRequest) {
    if (!req || !isWebRefundOwner(p)) refundStaffCandidate(p, 'admin.refunds.execute');
    const client = this.gateway.client();
    const before = await this.find(id);
    const { version, amountFen, reason } = record(input);
    const replace = resume === 'replace';
    const replacementReason = replace ? textField(reason, 200) : '';
    const retryCheck = replace ? checkReplacement : this.checkResumable.bind(this);
    if (resume) {
      await this.store.transaction(before.orderId, undefined, async ctx => {
        const r = await this.store.refund(ctx, id);
        await refundExecutor(ctx, p, r, true, req);
        retryCheck(r, version, amountFen);
      });
      // Recheck the original merchant refund number immediately before the explicit staff retry.
      const result = await this.queryOriginal(before);
      if (result !== (replace ? 'CLOSED' : 'MISSING')) return refundView(await this.find(id));
    }
    let evidence: Awaited<ReturnType<typeof readFeeEvidence>> | undefined;
    if (before.kind === 'ADMIN_FEE_RETURN' && (resume || before.state === 'APPROVED')) {
      if (!req) throw new ConflictException('请在退款管理中核对手续费补退');
      await this.store.readOrder(before.orderId, undefined, ctx => refundExecutor(ctx, p, before, Boolean(resume), req));
      evidence = await readFeeEvidence(this.store, before.orderId, this.gateway);
    }
    const prepared = await this.store.transaction(before.orderId, undefined, async ctx => {
      const r = await this.store.refund(ctx, id);
      const { actor, principal, ownerConfirmed, testSelfExecution } = await refundExecutor(ctx, p, r, Boolean(resume), req);
      if ((ownerConfirmed || r.feePolicy === 'ADMIN_CUSTOM' || amountFen !== undefined) && amountFen !== r.amountFen) {
        throw new ConflictException('请重新核对服务端核准退款金额');
      }
      if (resume) {
        retryCheck(r, version, amountFen);
      } else {
        if (['PROCESSING', 'SUCCEEDED', 'REVIEW'].includes(r.state)) return { send: false, refund: r };
        if (r.version !== version || r.state !== 'APPROVED') throw new ConflictException('须先审核批准');
      }
      if (!r.kind && ctx.tripSuspended && !resume) throw new ConflictException('班次已停运，请核对全额退款');
      if (!r.kind && !await coordinated(this.store, ctx)) throw new ConflictException('剩余儿童陪同不足');
      const payment = await checkedPayment(this.store, this.gateway, ctx, r);
      if (r.kind === 'ADMIN_FEE_RETURN') {
        if (!evidence) throw new ConflictException('请核对微信退款记录');
        await requireRefundBudget(this.store, ctx, r.amountFen, r.id);
        verifyFeeEvidence(payment, evidence);
        reconcileFeeLedger(evidence.rows, await orderRefunds(this.store, ctx), r);
      }
      if (replace) replaceAttempt(r, actor, replacementReason);
      r.state = 'PROCESSING';
      r.lastSubmittedAt = Date.now();
      r.notifyUrl ??= client.refundNotifyUrl;
      delete r.missingAt;
      r.executedBy ??= actor;
      if (testSelfExecution) {
        r.executionException = {
          policy: refundTestScope.policy,
          environmentId: refundTestScope.environmentId,
          actorId: actor,
          appliedAt: new Date().toISOString(),
        };
        await this.store.event(ctx, actor, 'REFUND_TEST_SINGLE_OPERATOR');
      }
      if (ownerConfirmed) {
        r.executionPolicy = 'OWNER_WEB_CONFIRMED_V1';
        const action = replace ? 'REFUND_OWNER_REPLACED_CLOSED'
          : resume ? 'REFUND_OWNER_RESUMED_SAME_NUMBER' : 'REFUND_OWNER_EXECUTION_PREPARED';
        await this.store.event(ctx, actor, action);
        await audit(ctx.tx, principal, action, r.id, r.executionPolicy, r.version, r.version + 1);
      }
      r.version += 1;
      await this.store.saveRefund(ctx, r);
      const action = replace ? 'REFUND_CLOSED_ATTEMPT_REPLACED'
        : resume ? 'REFUND_RESUMED_SAME_NUMBER' : 'REFUND_EXECUTION_PREPARED';
      await this.store.event(ctx, actor, action);
      return { send: true, refund: r, totalFen: payment.amountFen };
    });
    if (prepared.send) await this.submit(prepared.refund, prepared.totalFen!);
    return refundView(await this.find(id));
  }
  async trySelf(orderId: string, id: string) {
    const prepared = await this.store.transaction(orderId, undefined, ctx =>
      prepareSelfRefund(this.store, this.gateway, ctx, id));
    if (prepared) await this.submit(prepared.refund, prepared.totalFen);
    return refundView(await this.find(id));
  }
  private async submit(r: CloudRefund, totalFen: number) {
    try {
      const raw = r.amountFen === 0 ? null : await this.gateway.client().refund({
        outTradeNo: tradeNumber(r.orderId),
        outRefundNo: attemptNumber(r),
        totalFen,
        refundFen: r.amountFen,
        notifyUrl: r.notifyUrl,
      });
      await this.store.transaction(r.orderId, undefined, ctx => this.accept(ctx, r.id, raw));
    } catch {
      this.logger.warn('退款发起或结果落库未完成，保留原退款单等待查询');
    }
  }
  async accept(ctx: MoneyContext, id: string, raw: unknown, source: 'RESPONSE' | 'NOTIFICATION' = 'RESPONSE') {
    const r = await this.store.refund(ctx, id);
    const payment = await this.store.payment(ctx);
    if (!acceptsPayment(r, payment)) throw new ConflictException('缺少原收款凭证');
    if (!['PROCESSING', 'REVIEW', 'SUCCEEDED'].includes(r.state)) {
      throw new ConflictException('退款未准备执行');
    }
    let success = r.amountFen === 0 && raw === null;
    if (!success) {
      const evidence = receipt(r, payment, raw, source === 'NOTIFICATION');
      if (!evidence) return;
      if (evidence.acceptedAt && !r.providerAcceptedAt) {
        r.providerAcceptedAt = evidence.acceptedAt;
        if (r.state === 'SUCCEEDED' || r.providerState === 'CLOSED') await this.store.saveRefund(ctx, r);
      }
      if (r.state === 'SUCCEEDED') return;
      success = evidence.status === 'SUCCESS';
      if (!success && r.providerState === 'CLOSED') return;
      if (!success && evidence.status === 'PROCESSING' && r.providerState === 'ABNORMAL') return;
      const changed = r.providerState !== evidence.status || !!r.missingAt;
      delete r.missingAt;
      r.refundId = evidence.id;
      r.providerState = evidence.status;
      if (evidence.status === 'CLOSED' || evidence.status === 'ABNORMAL') {
        r.state = 'REVIEW';
        if (evidence.status === 'CLOSED') r.closedAt ??= new Date().toISOString();
        if (changed) await this.store.event(ctx, r.executedBy!, 'REFUND_PROVIDER_' + evidence.status);
      }
      if (changed && !success) r.version += 1;
    }
    if (r.state === 'SUCCEEDED') return;
    if (success) {
      await settleClaims(this.store, ctx, r, payment);
      r.state = 'SUCCEEDED';
      r.version += 1;
      await this.store.event(ctx, r.executedBy!, r.amountFen ? 'REFUND_SUCCEEDED' : 'ZERO_REFUND_TICKETS_VOID');
    }
    await this.store.saveRefund(ctx, r);
    if (success && ctx.order.suspension) await syncSuspensionRefunds(this.store, ctx);
    if (success && (ctx.order.inventoryStatus === 'RELEASED' || r.kind === 'JOURNEY_CARE')) await this.store.unlockOwner(ctx);
  }
  async recover(p: Principal, id: string) {
    const { refunds: [r] } = await readVisibleRefunds(this.store, p, id);
    if (!await this.reconcile(r)) {
      throw new ServiceUnavailableException('退款查询或回执核对未完成');
    }
    const { refunds: [updated] } = await readVisibleRefunds(this.store, p, id);
    return refundView(updated);
  }
  // Only authenticated channel responses can authorize a retry or replacement.
  private async queryOriginal(r: CloudRefund): Promise<'MISSING' | 'CLOSED' | 'OTHER'> {
    await this.store.transaction(r.orderId, undefined, async ctx => {
      const payment = await this.store.payment(ctx);
      if (!acceptsPayment(r, payment)) throw new ConflictException('缺少原收款');
      this.gateway.assertAccount(payment);
    });
    let raw: unknown;
    try {
      raw = r.amountFen === 0 ? null : await this.gateway.client().queryRefund(attemptNumber(r));
    } catch (error) {
      if (!(error instanceof WechatPayApiError) || error.status !== 404 || error.code !== 'RESOURCE_NOT_EXISTS') throw error;
      return this.store.transaction(r.orderId, undefined, async ctx => {
        const current = await this.store.refund(ctx, r.id);
        if (current.state === 'SUCCEEDED') return 'OTHER' as const;
        if (current.version !== r.version || current.state !== 'PROCESSING' || current.refundId) {
          throw new ConflictException('原退款状态已变化，请重新查询');
        }
        if (!current.missingAt) {
          current.missingAt = Date.now();
          current.version += 1;
          await this.store.saveRefund(ctx, current);
          await this.store.event(ctx, current.executedBy!, 'REFUND_PROVIDER_NOT_FOUND');
        }
        return 'MISSING' as const;
      });
    }
    await this.store.transaction(r.orderId, undefined, ctx => this.accept(ctx, r.id, raw));
    return raw && record(raw).status === 'CLOSED' ? 'CLOSED' : 'OTHER';
  }
  async reconcile(r: CloudRefund) {
    if (r.state === 'PENDING' && r.selfService) await this.trySelf(r.orderId, r.id);
    if (!['PROCESSING', 'REVIEW'].includes(r.state)) return true;
    try {
      await this.queryOriginal(r);
      return true;
    } catch {
      // No repeat refund POST; reservations and restrictions remain in place.
      this.logger.warn('退款查询或回执核对未完成；票券与座位继续保留');
      return false;
    }
  }
}
