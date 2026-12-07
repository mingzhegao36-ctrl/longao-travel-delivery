import { ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Trip, TripSuspension } from './catalog.service.js';
import { CloudTicketStore, digest } from './cloud-ticket-store.js';
import { orderRefunds, suspendOrder } from './cloud-trip-suspension-orders.js';
import type { SqlExecutor } from './database.service.js';

type Authorize = (tx: SqlExecutor) => Promise<string>;
type RecordDecision = (tx: SqlExecutor, decision: TripSuspension, version: number) => Promise<void>;

@Injectable()
export class CloudTripSuspensionService {
  constructor(private readonly store: CloudTicketStore) {}

  private async orders(tx: SqlExecutor, appid: string, tripId: string) {
    return (await tx.query<{ id: string }>(
      `SELECT id FROM cloud_bus_orders WHERE appid=$1 AND trip_id=$2
       AND state IN ('SUBMITTED','PAID','REVIEW') ORDER BY id`, [appid, tripId],
    )).rows;
  }

  private async impact(tx: SqlExecutor, appid: string, trip: Trip) {
    const orders = await this.orders(tx, appid, trip.id);
    const fingerprints: unknown[] = [];
    let tickets = 0;
    let expectedFen = 0;
    let paymentPending = 0;
    let refundPending = 0;
    let paidWithoutTicket = 0;
    for (const row of orders) {
      const order = await this.store.loadOrder(tx, appid, row.id);
      const ctx = { tx, appid, order };
      const eligible = (await this.store.tickets(ctx)).filter(ticket => ticket.state !== 'REFUNDED');
      const refunds = (await orderRefunds(this.store, ctx)).filter(r => !['REJECTED', 'WITHDRAWN', 'SUCCEEDED'].includes(r.state));
      if (order.status === 'SUBMITTED') paymentPending += 1;
      if (order.paymentStatus === 'PAID' && !eligible.length && order.status === 'REVIEW') paidWithoutTicket += 1;
      tickets += eligible.length;
      expectedFen += eligible.reduce((sum, ticket) => sum + ticket.unitFareFen, 0);
      refundPending += refunds.length;
      fingerprints.push([
        row.id, order.status, order.paymentStatus, order.inventoryStatus, order.paymentReview,
        eligible.map(ticket => [ticket.id, ticket.state, ticket.unitFareFen]),
        refunds.map(r => [r.id, r.state, r.version, r.amountFen]),
      ]);
    }
    return {
      tripId: trip.id, version: trip.version, departureAt: trip.departureAt,
      orderCount: orders.length, tickets, expectedFen, paymentPending, refundPending, paidWithoutTicket,
      previewToken: digest([trip.id, trip.version, fingerprints]),
    };
  }

  private ready() {
    if (!this.store.enabled() || process.env.BUS_ORDER_STORE !== 'mysql') {
      throw new ServiceUnavailableException('云票务存储未就绪，无法核对停运影响');
    }
  }

  async preview(id: string, authorize: Authorize) {
    this.ready();
    return this.store.catalog.snapshot(async (tx, appid, items) => {
      await authorize(tx);
      const trip = items.find(row => row.kind === 'trips' && row.body.id === id)?.body as Trip | undefined;
      if (!trip) throw new NotFoundException('班次不存在');
      return { ...await this.impact(tx, appid, trip), decision: trip.suspension ?? null };
    });
  }

  async confirm(id: string, key: string, token: string, reason: string, authorize: Authorize, record: RecordDecision) {
    this.ready();
    return this.store.catalog.snapshot(async (tx, appid, items) => {
      const actorId = await authorize(tx);
      const trip = items.find(row => row.kind === 'trips' && row.body.id === id)?.body as Trip | undefined;
      if (!trip) throw new NotFoundException('班次不存在');
      if (trip.suspension) {
        const prior = trip.suspension;
        if (prior.requestKey !== key || prior.actorId !== actorId || prior.reason !== reason || prior.previewToken !== token) {
          throw new ConflictException('该班已正式停运，请刷新查看原办理结果');
        }
        return prior;
      }
      if (!trip.enabled || Date.parse(trip.departureAt) <= Date.now()) throw new ConflictException('仅能在启用班次始发前确认整班停运');
      const impact = await this.impact(tx, appid, trip);
      if (impact.previewToken !== token) throw new ConflictException('乘客订单或班次已变化，请重新预览停运影响');
      const now = Date.now();
      const departure = Date.parse(trip.departureAt);
      if (!Number.isFinite(departure) || now >= departure) throw new ConflictException('已到整班始发时间，无法确认停运');
      const decision = { actorId, confirmedAt: new Date(now).toISOString(), reason, requestKey: key, previewToken: token };
      const after: Trip = {
        ...trip,
        enabled: false,
        salesPaused: true,
        updatedAt: decision.confirmedAt,
        version: trip.version + 1,
        checkinVersion: (trip.checkinVersion ?? trip.version) + 1,
        suspension: decision,
      };
      for (const row of await this.orders(tx, appid, id)) {
        const order = await this.store.loadOrder(tx, appid, row.id);
        await this.store.withLockedOrder(tx, appid, order, ctx => suspendOrder(this.store, ctx, decision));
      }
      await tx.query("UPDATE cloud_catalog_items SET body=$1 WHERE appid=$2 AND kind='trips' AND id=$3",
        [JSON.stringify(after), appid, id]);
      await tx.query(
        `INSERT INTO cloud_catalog_audit(appid,actor_id,kind,item_id,before_json,after_json)
         VALUES($1,$2,'suspension',$3,$4,$5)`,
        [appid, actorId, id, JSON.stringify(trip), JSON.stringify(after)],
      );
      await record(tx, decision, trip.version);
      if (Date.now() >= departure) throw new ConflictException('办理期间已到始发时间，本次停运未生效');
      return decision;
    });
  }
}
