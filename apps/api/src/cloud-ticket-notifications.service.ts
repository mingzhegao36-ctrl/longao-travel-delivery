import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { refundFromNumber } from './cloud-refund-attempts.js';
import { CloudTicketStore, digest, uuidNumber } from './cloud-ticket-store.js';
import { CloudWechatGateway } from './cloud-wechat-gateway.js';
import { CloudBusPaymentsService } from './cloud-bus-payments.service.js';
import { CloudBusRefundsService } from './cloud-bus-refunds.service.js';

export interface NotificationRequest {
  rawBody?: Buffer;
  headers: Record<string, string | string[] | undefined>;
}
@Injectable()
export class CloudTicketNotificationsService {
  constructor(
    @Inject(CloudTicketStore) private readonly store: CloudTicketStore,
    @Inject(CloudWechatGateway) private readonly gateway: CloudWechatGateway,
    @Inject(CloudBusPaymentsService) private readonly payments: CloudBusPaymentsService,
    @Inject(CloudBusRefundsService) private readonly refunds: CloudBusRefundsService,
  ) {}
  async receive(request: NotificationRequest) {
    if (!request.rawBody || request.rawBody.length > 262144) throw new BadRequestException('通知正文无效');
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === 'string') headers.set(name, value);
    }
    let notice: ReturnType<ReturnType<CloudWechatGateway['client']>['notification']>;
    try {
      notice = this.gateway.client().notification(headers, request.rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException('通知验签或结构核对失败');
    }
    if (typeof notice.eventId !== 'string' || notice.eventId.length > 80) throw new BadRequestException('通知编号无效');
    const id = uuidNumber(notice.resource.out_trade_no);
    const hash = digest({ type: notice.eventType, resource: notice.resource });
    const order = await this.store.transaction(id, undefined, async ctx => {
      const previous = (await ctx.tx.query<{ payload_hash: string; order_id: string }>(
        'SELECT payload_hash,order_id FROM cloud_pay_notifications WHERE appid=$1 AND event_id=$2',
        [ctx.appid, notice.eventId],
      )).rows[0];
      if (previous) {
        if (previous.payload_hash !== hash || previous.order_id !== id) throw new ConflictException('通知编号内容冲突');
        return ctx.order;
      }
      if (notice.eventType === 'TRANSACTION.SUCCESS') {
        if (notice.resource.trade_state !== 'SUCCESS') throw new BadRequestException('通知状态冲突');
        await this.payments.accept(ctx, notice.resource);
      } else {
        if (notice.resource.refund_status !== notice.eventType.slice('REFUND.'.length)) {
          throw new BadRequestException('退款通知状态冲突');
        }
        await this.refunds.accept(ctx, refundFromNumber(notice.resource.out_refund_no), notice.resource, 'NOTIFICATION');
      }
      await ctx.tx.query(`INSERT INTO cloud_pay_notifications
        (appid,event_id,payload_hash,order_id,event_type,processed_ms) VALUES($1,$2,$3,$4,$5,$6)`,
      [ctx.appid, notice.eventId, hash, id, notice.eventType, Date.now()]);
      return ctx.order;
    });
    if (notice.eventType === 'TRANSACTION.SUCCESS') await this.payments.processLinkedRefund(order);
  }
}
