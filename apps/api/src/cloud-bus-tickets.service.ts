import { Inject, Injectable } from '@nestjs/common';
import QRCode from 'qrcode';
import type { Principal } from './access.js';
import { CLOUD_TICKET_PREFIX, CloudTicketStore } from './cloud-ticket-store.js';
import { moneyPrincipal } from './cloud-money-validation.js';

@Injectable()
export class CloudBusTicketsService {
  constructor(@Inject(CloudTicketStore) private readonly store: CloudTicketStore) {}
  own(p: Principal, id: string) {
    const owner = moneyPrincipal(p, 'USER', 'own.orders');
    return this.store.readOrder(id, owner, async ctx => {
      const payment = await this.store.payment(ctx);
      const seats = ctx.order.reservation.seats - (ctx.order.refundedSeats || 0);
      let validOrder = ctx.order.status === 'PAID' && ctx.order.paymentStatus === 'PAID'
        && payment?.state === 'PAID' && !!payment.transactionId
        && payment.amountFen === ctx.order.amountDueFen && seats > 0;
      if (validOrder) {
        try {
          await this.store.reservations(ctx, 'SOLD', seats);
        } catch {
          validOrder = false;
        }
      }
      const checkinReady = this.store.checkinEnabled() && !ctx.order.suspension;
      const tickets = (await this.store.tickets(ctx)).map(ticket => {
        const { token, ...rest } = ticket;
        const canShowQr = checkinReady && validOrder && ticket.state === 'ISSUED';
        const matrix = canShowQr
          ? QRCode.create(CLOUD_TICKET_PREFIX + token, { errorCorrectionLevel: 'M' }).modules
          : null;
        return {
          ...rest,
          checkedAt: ticket.checkedAt ?? null,
          qr: matrix ? { size: matrix.size, data: Array.from(matrix.data) } : null,
        };
      });
      return {
        tickets,
        routeName: ctx.order.selection.routeName,
        fromName: ctx.order.selection.from.name,
        toName: ctx.order.selection.to.name,
        departureAt: ctx.order.selection.departureAt,
        dataMode: 'mysql-tickets',
        checkInEnabled: false,
        message: ctx.order.suspension ? '班次已停运，请在订单售后查看退款进度。' : checkinReady
          ? (validOrder
            ? '云端乘车凭证，每人一码；仅在乘客上车站发车当天 00:00 至发车前，由获该班次与上车站授权的当班人员扫码核销。'
            : '付款或座位状态尚未满足有效出票条件，请核对订单及退款进度。')
          : '电子票已按服务端付款结果登记；云端扫码核销尚未开放，请以订单及退款状态为准。',
      };
    });
  }
}
