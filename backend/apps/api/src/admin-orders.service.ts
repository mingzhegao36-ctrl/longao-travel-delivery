import { paymentNumbers, receiptNumber, tradeNumber } from './cloud-order-numbers.js';
import { feeReturnView } from './cloud-fee-return-policy.js';
import { mayApproveFeeReturn } from './cloud-fee-return.js';
import { orderRefunds } from './cloud-trip-suspension-orders.js';
import { lookupOrderId, orderSearchTerm, scanOrderSnapshots } from './admin-orders-search.js';
import { orderListReader } from './cloud-order-list-read-port.js';
import { adminRefundView } from './admin-refund-view.js';
import { Injectable } from '@nestjs/common';
import { DatabaseService } from './database.service.js';
import { CloudTicketStore, type StoredOrderSnapshot } from './cloud-ticket-store.js';
import { CloudBusPaymentsService } from './cloud-bus-payments.service.js';
import { handlePaymentException } from './admin-payment-exceptions.js';
import { paymentCheckIntervalMs } from './cloud-payment-close.js';
import { config, fail, object, text, uuid } from './admin-http.js';
import type { AdminRequest } from './admin-http.js';
import { session } from './admin-session.js';
import { allowed, maskName, refundReads, requireBusiness, scopeSql } from './admin-business-policy.js';
import type { CloudRefund } from './cloud-ticket-types.js';
import type { CloudOrder } from './cloud-bus-order-types.js';
import { isSelfRefundReview } from './self-refund-policy.js';
import { isWebRefundOwner, webRefundExecutionMode } from './staff-refund-authorization.js';
import { ticketRefundableFen } from './cloud-refund-custom.js';
import { sameStaffActor } from './staff-identity.js';

@Injectable()
export class AdminOrdersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly store: CloudTicketStore,
    private readonly payments: CloudBusPaymentsService,
  ) {}

  private summary(o: CloudOrder) {
    return {
      id: o.id, orderNo: tradeNumber(o.id), businessType: o.businessType, createdAt: o.createdAt,
      status: o.status, paymentStatus: o.paymentStatus, inventoryStatus: o.inventoryStatus, paymentReview: o.paymentReview,
      fulfillmentStatus: o.fulfillmentStatus, amountDueFen: o.amountDueFen,
      refundedFen: o.refundedFen || 0, passengerCount: o.passengers.length,
      tripId: o.selection.tripId, routeName: o.selection.routeName,
      departureAt: o.selection.originDepartureAt,
    };
  }

  private async withReceipts<T extends { id: string }>(appid: string, items: T[]) {
    const numbers = await paymentNumbers(this.db, appid, items.map(item => item.id));
    return items.map(item => ({ ...item, transactionId: numbers.get(item.id) }));
  }

  async tripChoices(req: AdminRequest, input: unknown) {
    const date = text(input, 10, 10);
    const start = Date.parse(date + 'T00:00:00+08:00');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(start)
      || new Date(start + 28800000).toISOString().slice(0, 10) !== date) fail(400, 'INVALID_REQUEST');
    const p = (await session(this.db, req)).principal;
    const params: unknown[] = [config().appid];
    const scope = scopeSql(p, ['admin.orders.read'], params);
    const depart = "JSON_UNQUOTE(JSON_EXTRACT(o.body, '$.selection.originDepartureAt'))";
    // Stored snapshots can carry UTC or an explicit offset. Narrow in SQL, then compare instants.
    params.push(new Date(start - 86400000).toISOString().slice(0, 10),
      new Date(start + 172800000).toISOString().slice(0, 10));
    const { rows } = await this.db.query<{ id: string; routeId: string; routeName: string; departureAt: string }>(
      `SELECT DISTINCT o.trip_id AS id,
         JSON_UNQUOTE(JSON_EXTRACT(o.body, '$.selection.routeId')) AS routeId,
         JSON_UNQUOTE(JSON_EXTRACT(o.body, '$.selection.routeName')) AS routeName,
         ${depart} AS departureAt FROM cloud_bus_orders o
       WHERE o.appid=$1 AND ${scope} AND LEFT(${depart},10) BETWEEN $${params.length - 1} AND $${params.length}`,
      params,
    );
    return rows.filter(row => Date.parse(row.departureAt) >= start && Date.parse(row.departureAt) < start + 86400000)
      .sort((a, b) => Date.parse(a.departureAt) - Date.parse(b.departureAt) || a.id.localeCompare(b.id));
  }

  async list(req: AdminRequest, input: unknown) {
    const q = object(input, [], ['id', 'q', 'tripId', 'state', 'cursor', 'date']);
    const p = (await session(this.db, req)).principal;
    const appid = config().appid;
    const term = q.q === undefined ? undefined : orderSearchTerm(q.q);
    const reader = orderListReader(this.db, appid, p, q, term?.id);
    if (term && !term.id) {
      const result = await scanOrderSnapshots(reader, term, row => this.store.openOrderSnapshot(appid, row.id, row),
        order => this.summary(order));
      const items = await this.withReceipts(appid, result.items);
      await session(this.db, req);
      return { ...result, items };
    }
    const rows = await reader.ids();
    const summaries = [];
    for (const row of rows.slice(0, 30)) {
      summaries.push(this.summary(await this.store.loadOrder(this.db, appid, row.id)));
    }
    const items = await this.withReceipts(appid, summaries);
    await session(this.db, req);
    const nextCursor = rows.length > 30 ? rows[29].id : null;
    return term ? { items, nextCursor, truncated: false } : { items, nextCursor };
  }

  async order(req: AdminRequest, id: string, codes = ['admin.orders.read']) {
    uuid(id);
    const p = (await session(this.db, req)).principal;
    // Check relational scope before decrypting the record.
    const params: unknown[] = [config().appid, id];
    const scope = scopeSql(p, codes, params);
    const found = (await this.db.query(
      `SELECT o.id FROM cloud_bus_orders o WHERE o.appid=$1 AND o.id=$2 AND ${scope}`, params,
    )).rows[0];
    if (!found) fail(404, 'RESOURCE_NOT_FOUND');
    const order = await this.store.loadOrder(this.db, config().appid, id);
    requireBusiness(p, codes, order.selection.tripId);
    return { p, order, ctx: { tx: this.db, appid: config().appid, order } };
  }

  async paymentException(req: AdminRequest, id: string, input: unknown) {
    await session(this.db, req, true, true);
    const { order } = await this.order(req, id, ['admin.refunds.review']);
    await handlePaymentException(this.payments, req, id, order.ownerId, input);
    return this.detail(req, id);
  }

  private async rebookings(p: Awaited<ReturnType<typeof session>>['principal'], o: CloudOrder) {
    const appid = config().appid;
    const sourceId = o.rebooking?.sourceOrderId || o.id;
    const params: unknown[] = [appid, sourceId];
    const scope = scopeSql(p, ['admin.orders.read'], params);
    const accessible = (await this.db.query(
      'SELECT o.id FROM cloud_bus_orders o WHERE o.appid=$1 AND o.id=$2 AND ' + scope, params,
    )).rows.length;
    if (!accessible) return [];
    const rows = (await this.db.query<{ id: string; body: string }>(
      'SELECT id,body FROM cloud_bus_refunds WHERE appid=$1 AND order_id=$2 ORDER BY updated_ms,id',
      [appid, sourceId],
    )).rows;
    const links = [];
    for (const row of rows) {
      const refund = this.store.open<CloudRefund>('refund', appid, row.id, row.body);
      if (refund.kind !== 'REBOOKING' || !refund.rebookingTargetId
        || (o.rebooking && refund.rebookingTargetId !== o.id)) continue;
      const targetParams: unknown[] = [appid, refund.rebookingTargetId];
      const targetScope = scopeSql(p, ['admin.orders.read'], targetParams);
      const targetAllowed = (await this.db.query(
        'SELECT o.id FROM cloud_bus_orders o WHERE o.appid=$1 AND o.id=$2 AND ' + targetScope, targetParams,
      )).rows.length;
      if (!targetAllowed) continue;
      const source = await this.store.loadOrder(this.db, appid, sourceId, o.ownerId);
      const target = await this.store.loadOrder(this.db, appid, refund.rebookingTargetId, o.ownerId);
      links.push({
        refundId: refund.id, refundState: refund.state,
        refundFen: refund.amountFen, feeFen: refund.feeFen,
        source: this.summary(source), target: this.summary(target),
      });
    }
    return links;
  }

  async detail(req: AdminRequest, reference: string) {
    const id = lookupOrderId(reference);
    const { p, order: o, ctx } = await this.order(req, id);
    const rebookings = await this.rebookings(p, o);
    const tickets = (await this.store.tickets(ctx)).map(t => ({
      id: t.id, nameMasked: maskName(t.name), ticketType: t.ticketType,
      refundableFen: ticketRefundableFen(t), careRefundedFen: t.careRefundedFen ?? 0,
      unitFareFen: t.unitFareFen, state: t.state, issuedAt: t.issuedAt, checkedAt: t.checkedAt,
    }));
    const payment = await this.store.payment(ctx);
    const events = (await this.db.query<{ action: string; created_ms: number }>(
      `SELECT action,UNIX_TIMESTAMP(created_at)*1000 AS created_ms FROM cloud_bus_events
       WHERE appid=$1 AND order_id=$2 ORDER BY seq DESC LIMIT 100`,
      [ctx.appid, id],
    )).rows.map(event => ({ action: event.action, created_at: new Date(Number(event.created_ms)).toISOString() }));
    await session(this.db, req);
    const own = await sameStaffActor(this.db, ctx.appid, o.ownerId, p.staff!.canonicalActorId);
    const canApply = allowed(p, ['admin.refunds.apply'], o.selection.tripId)
      && o.status === 'PAID'
      && tickets.some(ticket => ticket.state === 'ISSUED' && ticket.refundableFen > 0)
      && !own;
    return {
      ...this.summary(o), tickets, events, rebookings,
      transactionId: receiptNumber(id, payment),
      paymentState: payment?.state || 'NOT_OPEN',
      canResolvePayment: allowed(p, ['admin.refunds.review'], o.selection.tripId)
        && !own,
      missingReviewAt: payment?.firstMissingAfterDeadlineAt
        ? new Date(payment.firstMissingAfterDeadlineAt + paymentCheckIntervalMs).toISOString() : undefined,
      unticketedRefundId: payment?.unticketedRefundId,
      paymentDeadline: o.reservation.paymentDeadline,
      paymentReceipt: payment?.transactionId && payment.paidAt && ['PAID', 'REVIEW'].includes(payment.state)
        ? { paidAt: payment.paidAt, amountFen: payment.amountFen, transactionTail: payment.transactionId.slice(-6) }
        : null,
      contact: { nameMasked: maskName(o.contact.name), phoneMasked: o.contact.phone.replace(/.(?=.{4})/g, '*') },
      passengers: o.passengers.map(person => ({
        nameMasked: maskName(person.name), documentType: person.documentType,
        documentNumberMasked: '****' + person.documentNumber.slice(-4),
      })),
      canCare: process.env.CLOUD_BUS_AFTERSALES_ENABLED === 'true'
        && allowed(p, ['admin.support', 'admin.refunds.execute'], o.selection.tripId),
      canApply,
      canWaiveRefundFee: isWebRefundOwner(p) && canApply,
    };
  }

  async refunds(req: AdminRequest, input: unknown) {
    const q = object(input, [], ['state', 'cursor', 'orderId']);
    const p = (await session(this.db, req)).principal;
    const params: unknown[] = [config().appid];
    const clauses = ['r.appid=$1', scopeSql(p, refundReads, params)];
    if (q.state) {
      const state = text(q.state);
      if (!['PENDING', 'COORDINATION', 'APPROVED', 'PROCESSING', 'SUCCEEDED',
        'REJECTED', 'WITHDRAWN', 'REVIEW'].includes(state)) fail(400, 'INVALID_REQUEST');
      params.push(state);
      clauses.push('r.state=$' + params.length);
    }
    for (const [key, column, operator] of [['cursor', 'r.id', '>'], ['orderId', 'r.order_id', '=']]) {
      if (q[key]) {
        params.push(key === 'orderId' ? lookupOrderId(q[key]) : uuid(q[key]));
        clauses.push(column + operator + '$' + params.length);
      }
    }
    const appid = config().appid;
    const rows = (await this.db.query<StoredOrderSnapshot & { id: string; order_id: string; refund_body: string }>(
      `SELECT r.id,r.body AS refund_body,r.order_id,o.body,o.owner_id,o.state,o.deadline_ms
       FROM cloud_bus_refunds r JOIN cloud_bus_orders o
       ON o.appid=r.appid AND o.id=r.order_id WHERE ${clauses.join(' AND ')} ORDER BY r.id LIMIT 31`, params,
    )).rows;
    const items = rows.slice(0, 30).map(row => {
      const order = this.store.openOrderSnapshot(appid, row.order_id, row);
      const refund = this.store.open<CloudRefund>('refund', appid, row.id, row.refund_body);
      return { ...this.refundView(refund), orderNo: tradeNumber(order.id) };
    });
    await session(this.db, req);
    return { items, nextCursor: rows.length > 30 ? rows[29].id : null };
  }

  refundView(r: CloudRefund) {
    return adminRefundView(r);
  }

  async refund(req: AdminRequest, id: string) {
    uuid(id);
    await session(this.db, req);
    const row = (await this.db.query<{ order_id: string }>(
      'SELECT order_id FROM cloud_bus_refunds WHERE appid=$1 AND id=$2', [config().appid, id],
    )).rows[0];
    if (!row) fail(404, 'RESOURCE_NOT_FOUND');
    const value = await this.order(req, row.order_id, refundReads);
    const r = await this.store.refund(value.ctx, id);
    const related = await orderRefunds(this.store, value.ctx);
    const current = (await session(this.db, req)).principal;
    const actor = current.staff!.canonicalActorId;
    const own = await sameStaffActor(this.db, config().appid, r.ownerId, actor);
    const applicant = r.requestedBy && await sameStaffActor(this.db, config().appid, r.requestedBy, actor);
    const reviewer = !isSelfRefundReview(r) && r.reviewedBy && await sameStaffActor(this.db, config().appid, r.reviewedBy, actor);
    const executionMode = own || !r.reviewedBy ? null : webRefundExecutionMode(
      current, value.order.selection.tripId, Boolean(reviewer),
    );
    return {
      refund: { ...this.refundView(r), orderNo: tradeNumber(value.order.id) },
      feeReturn: !own && mayApproveFeeReturn(current, value.order.selection.tripId) ? feeReturnView(r, related) : undefined,
      originalPaidFen: (await this.store.payment(value.ctx))?.amountFen || 0,
      succeededFen: related.filter(item => item.state === 'SUCCEEDED').reduce((sum, item) => sum + item.amountFen, 0),
      inFlightFen: related.filter(item => ['PROCESSING', 'REVIEW'].includes(item.state))
        .reduce((sum, item) => sum + item.amountFen, 0),
      canReview: !own && (!applicant || (['ADMIN_FULL', 'ADMIN_CUSTOM'].includes(r.feePolicy || '') && isWebRefundOwner(current)))
        && allowed(current, ['admin.refunds.review'], value.order.selection.tripId),
      canWaiveRefundFee: !own && !r.kind && ['PENDING', 'COORDINATION'].includes(r.state)
        && (!applicant || ['ADMIN_FULL', 'ADMIN_CUSTOM'].includes(r.feePolicy || '')) && isWebRefundOwner(current)
        && allowed(current, ['admin.refunds.review'], value.order.selection.tripId),
      canExecute: executionMode !== null,
      executionMode,
    };
  }
}
