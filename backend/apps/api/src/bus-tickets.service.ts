import { tripSuspended } from './trip-suspension.js';
import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import QRCode from 'qrcode';
import { demoEnabled } from './auth.service.js';
import { CatalogService } from './catalog.service.js';
import { DispatchService } from './dispatch.service.js';
import { canUse, modules, type Principal } from './access.js';
import type { BusOrder } from './bus-orders.service.js';
import { canDisplayTickets, type BusTicket } from './bus-tickets.js';

@Injectable()
export class BusTicketsService {
  constructor(@Inject(CatalogService) private readonly catalog: CatalogService, @Inject(DispatchService) private readonly dispatch: DispatchService) {}
  private local(p: Principal) { if (!demoEnabled() || !p.demo) throw new ForbiddenException('票券目前仅在本地演示开放'); }
  own(p: Principal, orderId: string) {
    this.local(p);
    if (!canUse(p, modules.find(m => m.key === 'journeys')!)) throw new ForbiddenException('请以用户身份查看本人票券');
    return this.catalog.transaction(db => {
      const row = db.prepare('SELECT body FROM bus_orders WHERE id=? AND owner_id=?').get(orderId, p.identity.id);
      if (!row) throw new NotFoundException('订单不存在或无权查看');
      const order = JSON.parse(String(row.body)) as BusOrder;
      const suspended=tripSuspended(db,order.selection.tripId);
      const available = !suspended && canDisplayTickets(db, order);
      const tickets = db.prepare('SELECT body,token FROM bus_tickets WHERE order_id=? ORDER BY rowid').all(orderId).map(row => {
        const t = JSON.parse(String(row.body)) as BusTicket;
        const used=db.prepare('SELECT body FROM bus_checkins WHERE ticket_id=?').get(t.id);
        const restriction=db.prepare('SELECT kind FROM ticket_restrictions WHERE ticket_id=?').get(t.id),held=!!restriction;
        const matrix = available && !used && !held ? QRCode.create('LONGAO:LOCAL:TICKET:1:' + row.token, {errorCorrectionLevel: 'M'}).modules : null;
        return {...t, state: suspended ? 'SUSPENDED' : restriction?.kind==='REFUNDED'?'REFUNDED':used ? 'CHECKED_IN' :restriction?.kind==='CARE_PENDING'?'CARE_PENDING':restriction?.kind==='REFUND_PENDING'?'REFUND_PENDING':restriction?.kind==='CORRECTION_PENDING'?'CORRECTION_PENDING':available && !held ? 'ISSUED_LOCAL' : 'BLOCKED', checkedAt:used?JSON.parse(String(used.body)).checkedAt:null, qr: matrix ? {size: matrix.size, data: Array.from(matrix.data)} : null};
      });
      return {tickets, routeName: order.selection.routeName, fromName: order.selection.from.name, toName: order.selection.to.name,
        departureAt: order.selection.departureAt, dataMode: 'local-persisted-demo', checkInEnabled: false,
        message: available ? '本地模拟票券，每人一码；不用于实际乘车，须由获班次授权的工作人员在线核销。' : '付款及座位未满足出票条件，或订单需要人工核对。'};
    });
  }
  manifest(p: Principal, tripId: string) {
    this.local(p);
    // Use the existing role permission gate, then re-check assignment INSIDE the read transaction.
    this.dispatch.detail(p, tripId);
    return this.catalog.transaction(db => {
      const plan = db.prepare('SELECT merchant_id,driver_id,body FROM dispatch_plans WHERE trip_id=?').get(tripId);
      if (!plan || (p.role === 'DRIVER' && plan.driver_id !== p.identity.driverId) || (p.role === 'MERCHANT' && plan.merchant_id !== p.identity.merchantId)) throw new NotFoundException('任务不存在或已改派');
      const entries: {ticketId:string;nameMasked:string;ticketType:string;fromName:string;toName:string;departureAt:string}[] = [];
      const orders = db.prepare("SELECT body FROM bus_orders WHERE json_extract(body,'$.selection.tripId')=? AND json_extract(body,'$.status')='PAID'").all(tripId);
      for (const row of orders) {
        const order = JSON.parse(String(row.body)) as BusOrder;
        if(tripSuspended(db,order.selection.tripId))continue;
        if (!canDisplayTickets(db, order)) continue;
        for (const row of db.prepare('SELECT body FROM bus_tickets WHERE order_id=? ORDER BY rowid').all(order.id)) {
          const t = JSON.parse(String(row.body)) as BusTicket;
          if(db.prepare("SELECT 1 FROM ticket_restrictions WHERE ticket_id=? AND kind='REFUNDED'").get(t.id))continue;
          entries.push({ticketId:t.id,nameMasked:Array.from(t.name)[0]+'**',ticketType:t.ticketType,
            fromName:order.selection.from.name,toName:order.selection.to.name,departureAt:order.selection.departureAt});
        }
      }
      return {entries, planVersion: JSON.parse(String(plan.body)).version, total: entries.length, checkInEnabled:false, dataMode:'local-persisted-demo'};
    });
  }
}
