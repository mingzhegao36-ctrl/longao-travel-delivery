import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Principal } from './access.js';
import type { MoneyContext } from './cloud-ticket-types.js';
import type { CloudIncident } from './cloud-aftersales-types.js';
import { CloudTicketStore, digest } from './cloud-ticket-store.js';
import { record, textField } from './cloud-money-validation.js';
import { aftersalesKey, requireAftersales } from './cloud-aftersales-store.js';
import { currentRefundActor } from './staff-refund-authorization.js';
import { sameStaffActor } from './staff-identity.js';
@Injectable()
export class CloudBusIncidentService {
  constructor(private readonly store: CloudTicketStore) {}
  private async staff(ctx: MoneyContext, p: Principal, permission: string) {
    const { actor } = await currentRefundActor(ctx, p, permission);
    if (await sameStaffActor(ctx.tx, ctx.appid, ctx.order.ownerId, actor)) {
      throw new ConflictException('不能登记本人订单的运行异常');
    }
    return actor;
  }
  async incident(p: Principal, value: unknown) {
    requireAftersales(this.store);
    const data = record(value);
    const key = aftersalesKey(data.requestKey);
    const tripId = textField(data.tripId, 36);
    const reason = textField(data.reason, 300);
    const evidence = textField(data.evidence, 600);
    if (!Array.isArray(data.orderIds) || !data.orderIds.length || data.orderIds.length > 100) {
      throw new BadRequestException('请选择本次异常涉及的订单');
    }
    const ids = [...new Set(data.orderIds.map(id => textField(id, 36)))].sort();
    const hash = digest({ tripId, ids, reason, evidence });
    return this.store.transaction(ids[0], undefined, async ctx => {
      const actor = await this.staff(ctx, p, 'admin.support');
      const previous = (await ctx.tx.query<{ id: string; body: string; payload_hash: string }>(
        'SELECT id,body,payload_hash FROM cloud_bus_incidents WHERE appid=$1 AND actor_id=$2 AND request_key=$3',
        [ctx.appid, actor, key],
      )).rows[0];
      if (previous) {
        if (previous.payload_hash !== hash) throw new ConflictException('请求标识内容冲突');
        return { id: previous.id };
      }
      for (const id of ids) {
        const order = await this.store.loadOrder(ctx.tx, ctx.appid, id);
        if (order.selection.tripId !== tripId || order.status !== 'PAID'
          || Date.now() < Date.parse(order.selection.departureAt)) throw new ConflictException('异常订单班次或发车时间不符');
        await this.staff({ ...ctx, order }, p, 'admin.support');
      }
      const incident: CloudIncident = {
        id: randomUUID(), tripId, orderIds: ids, actorId: actor, reason, evidence, createdAt: new Date().toISOString(),
      };
      await ctx.tx.query(`INSERT INTO cloud_bus_incidents
        (appid,id,trip_id,actor_id,request_key,payload_hash,created_ms,body) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [ctx.appid, incident.id, tripId, actor, key, hash, Date.now(),
        this.store.seal('incident', ctx.appid, incident.id, incident)]);
      for (const id of ids) await this.store.event({ ...ctx, order: { ...ctx.order, id } }, actor, 'INCIDENT_REGISTERED');
      return { id: incident.id };
    });
  }
}
