import { approveFeeReturn, registerFeeReceipt } from './cloud-fee-return.js';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from './database.service.js';
import { CloudTicketStore } from './cloud-ticket-store.js';
import { CloudBusRefundsService } from './cloud-bus-refunds.service.js';
import { AdminOrdersService } from './admin-orders.service.js';
import { config, fail, object, text } from './admin-http.js';
import type { AdminRequest } from './admin-http.js';
import { session } from './admin-session.js';
import { requireBusiness } from './admin-business-policy.js';
import type { CloudRefund } from './cloud-ticket-types.js';

@Injectable()
export class AdminRefundsService {
  constructor(private readonly db: DatabaseService, private readonly orders: AdminOrdersService,
    private readonly refunds: CloudBusRefundsService, private readonly store: CloudTicketStore) {}

  async apply(req: AdminRequest, id: string, input: unknown, quote: boolean) {
    const { principal } = await session(this.db, req, true, true);
    const { order } = await this.orders.order(req, id, ['admin.refunds.apply']);
    requireBusiness(principal, ['admin.refunds.apply'], order.selection.tripId);
    const body = quote ? object(input, ['ticketIds'], ['feePolicy', 'customAmountFen'])
      : object(input, ['ticketIds', 'priceToken', 'requestKey', 'reason'], ['feePolicy', 'customAmountFen']);
    return quote ? this.refunds.quote(principal, id, body) : this.refunds.apply(principal, id, body);
  }

  async result(req: AdminRequest, id: string, key: string) {
    const { p } = await this.orders.order(req, id, ['admin.refunds.apply']);
    text(key, 16, 80);
    const row = (await this.db.query<{ id: string; body: string }>(
      'SELECT id,body FROM cloud_bus_refunds WHERE appid=$1 AND order_id=$2 AND request_key=$3',
      [config().appid, id, key],
    )).rows[0];
    if (!row) return { refund: null };
    const r = this.store.open<CloudRefund>('refund', config().appid, row.id, row.body);
    if (r.requestedBy !== p.staff!.staffId) fail(404, 'RESOURCE_NOT_FOUND');
    return { refund: this.orders.refundView(r) };
  }

  async action(req: AdminRequest, id: string, action: string, input: unknown) {
    const p = (await session(this.db, req, true, action !== 'recover')).principal;
    const detail = await this.orders.refund(req, id);
    if (action === 'recover') {
      // Reconcile queries the existing provider refund number only. This is
      // intentionally available to read-only staff and never invokes execute.
      const { ctx } = await this.orders.order(req, detail.refund.orderId,
        ['admin.refunds.read', 'admin.refunds.apply', 'admin.refunds.review', 'admin.refunds.execute']);
      const r = await this.store.refund(ctx, id);
      if (!await this.refunds.reconcile(r)) throw new ServiceUnavailableException('原退款查询未完成，请稍后再查');
      return this.orders.refund(req, id);
    }
    if (action === 'fee-return') {
      await approveFeeReturn(this.store, req, detail.refund.orderId, id, input);
    } else if (action === 'register-fee-receipt') {
      const { ctx } = await this.orders.order(req, detail.refund.orderId, ['admin.refunds.review']);
      await registerFeeReceipt(this.store, req, await this.store.refund(ctx, id), input, this.refunds.settlement.gateway);
    } else if (action === 'review') {
      const body = object(input, ['version', 'action', 'reason'], ['waiveFee', 'customAmountFen']);
      await this.refunds.review(p, id, body);
    } else if (action === 'execute') {
      const body = object(input, ['version'], ['amountFen']);
      await this.refunds.settlement.execute(p, id, body, false, req);
    } else if (action === 'resume') {
      const body = object(input, ['version', 'amountFen']);
      if (body.amountFen !== detail.refund.amountFen) fail(409, 'VERSION_CONFLICT');
      await this.refunds.settlement.execute(p, id, body, true, req);
    } else if (action === 'replace-closed') {
      const body = object(input, ['version', 'amountFen', 'reason']);
      await this.refunds.settlement.execute(p, id, body, 'replace', req);
    } else fail(404, 'RESOURCE_NOT_FOUND');
    return this.orders.refund(req, id);
  }
}
