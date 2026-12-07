import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { CloudTicketStore } from './cloud-ticket-store.js';
import { CloudBusPaymentsService } from './cloud-bus-payments.service.js';
import { paymentCheckIntervalMs } from './cloud-payment-close.js';
import { CloudBusRefundsService } from './cloud-bus-refunds.service.js';
import type { CloudRefund } from './cloud-ticket-types.js';

@Injectable()
export class CloudTicketRecoveryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CloudTicketRecoveryService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private stopped = false;
  private paymentCursor = '';
  private refundCursor = '';
  constructor(
    @Inject(CloudTicketStore) private readonly store: CloudTicketStore,
    @Inject(CloudBusPaymentsService) private readonly payments: CloudBusPaymentsService,
    @Inject(CloudBusRefundsService) private readonly refunds: CloudBusRefundsService,
  ) {}
  async sweep() {
    if (this.running || this.stopped || !this.store.enabled()) return;
    this.running = this.run();
    try { await this.running; } finally { this.running = undefined; }
  }
  private async run() {
    const batch = await this.store.read(async (tx, appid) => {
      const payments = (await tx.query<{ order_id: string; owner_id: string }>(
        `SELECT p.order_id,o.owner_id FROM cloud_bus_payments p JOIN cloud_bus_orders o
        ON p.appid=o.appid AND p.order_id=o.id
        WHERE p.appid=$1 AND (p.state NOT IN ('PAID','CLOSED','REVIEW')
          OR (p.state='REVIEW' AND o.state='SUBMITTED' AND p.updated_ms<=$3))
          AND p.order_id>$2 ORDER BY p.order_id LIMIT 20`,
        [appid, this.paymentCursor, Date.now() - paymentCheckIntervalMs],
      )).rows;
      const refunds = (await tx.query<{ id: string; body: string }>(
        `SELECT id,body FROM cloud_bus_refunds WHERE appid=$1 AND state IN ('PENDING','PROCESSING','REVIEW')
        AND id>$2 ORDER BY id LIMIT 20`, [appid, this.refundCursor],
      )).rows;
      return { payments, refunds: refunds.map(row => this.store.open<CloudRefund>('refund', appid, row.id, row.body)) };
    });
    this.paymentCursor = batch.payments.length === 20 ? batch.payments[19].order_id : '';
    this.refundCursor = batch.refunds.length === 20 ? batch.refunds[19].id : '';
    for (const p of batch.payments) {
      if (this.stopped) return;
      try { await this.payments.recover(p.owner_id, p.order_id); }
      catch { this.logger.warn('票务支付恢复未完成；保留原状态，等待下轮核对'); }
    }
    for (const r of batch.refunds) {
      if (this.stopped) return;
      try { await this.refunds.reconcile(r); }
      catch { this.logger.warn('票务退款恢复未完成；保留原状态，等待下轮核对'); }
    }
  }
  onModuleInit() {
    if (!this.store.enabled() || process.env.CLOUD_TICKETING_WORKER_ENABLED !== 'true') return;
    this.timer = setInterval(() => {
      void this.sweep().catch(() => this.logger.warn('票务恢复任务暂不可用'));
    }, 30000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }
}
