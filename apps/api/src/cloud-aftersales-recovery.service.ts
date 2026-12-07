import { Injectable, Logger } from '@nestjs/common';
import { CloudTicketStore } from './cloud-ticket-store.js';
import { CloudBusRebookingService } from './cloud-bus-rebooking.service.js';
import { aftersalesEnabled } from './cloud-aftersales-store.js';

@Injectable()
export class CloudAftersalesRecoveryService {
  private readonly logger = new Logger(CloudAftersalesRecoveryService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private stopped = false;
  private cursor = '';
  constructor(private readonly store: CloudTicketStore, private readonly rebookings: CloudBusRebookingService) {}
  async sweep() {
    if (this.running || this.stopped || !aftersalesEnabled() || !this.store.enabled()) return;
    this.running = this.run();
    try { await this.running; } finally { this.running = undefined; }
  }
  private async run() {
    const rows = await this.store.read(async (tx, appid) => (await tx.query<{ id: string; owner_id: string }>(
      `SELECT id,owner_id FROM cloud_bus_rebookings WHERE appid=$1 AND id>$2
        AND state NOT IN ('COMPLETED','CANCELLED') ORDER BY id LIMIT 50`, [appid, this.cursor],
    )).rows);
    if (!rows.length) this.cursor = '';
    for (const row of rows) {
      if (this.stopped) return;
      try { await this.rebookings.recoverOrder(row.owner_id, row.id); }
      catch { this.logger.warn('改签恢复未完成，保留原订单与退款记录'); }
      this.cursor = row.id;
    }
  }
  onModuleInit() {
    if (!aftersalesEnabled() || process.env.CLOUD_TICKETING_WORKER_ENABLED !== 'true') return;
    this.timer = setInterval(() => {
      void this.sweep().catch(() => this.logger.warn('改签恢复扫描失败'));
    }, 5000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }
}
