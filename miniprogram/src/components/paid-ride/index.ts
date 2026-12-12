import { chinaTime, type BusOrder } from '../../utils/bus-orders';
import { message, request, token } from '../../utils/session';
import { drawTicketQr, qrLayout, type TicketMatrix } from '../../utils/ticket-qr';

interface RideTicket {
  id: string;
  name: string;
  state: string;
  qr: TicketMatrix | null;
}

const states: Record<string, string> = {
  CHECKED_IN: '已核销', REFUNDED: '已退票', REFUND_PENDING: '退票处理中',
  CORRECTION_PENDING: '资料更正中', CARE_PENDING: '售后处理中', SUSPENDED: '班次已停运',
};

function tripDate(iso: string) {
  const beijing = chinaTime(iso);
  const day = new Date(beijing.slice(0, 10) + 'T00:00:00Z').getUTCDay();
  return beijing.slice(5, 7) + '月' + beijing.slice(8, 10) + '日 周' + '日一二三四五六'[day];
}

function rideState(order: BusOrder, tickets: RideTicket[]) {
  if (order.suspension) return '班次已停运';
  if (order.inventoryStatus === 'RELEASED' || order.remainingSeats === 0) return '已退票';
  if (order.refundedSeats) return '部分已退票';
  const first = tickets[0];
  if (first && tickets.every(t => t.state === first.state) && states[first.state]) return states[first.state];
  if (tickets.some(t => t.state === 'CHECKED_IN')) return '部分已核销';
  return tickets.some(t => t.state === 'ISSUED' || t.state === 'ISSUED_LOCAL') ? '待乘车' : '已付款';
}

Component({
  properties: {
    order: Object,
    statusText: String,
    trip: Object,
    passengers: Array,
    total: String,
    created: String,
    local: Boolean,
    contact: String,
    phone: String,
    fares: Array,
    fare: String,
    actionError: String,
  },
  data: {
    ticketed: false, showBoarding: false, epoch: 0, rideState: '', date: '', start: '', end: '', expanded: false,
    tickets: [] as RideTicket[], labels: [] as string[], index: 0, qrSize: 0,
    ticketNote: '', ticketError: '', loading: false,
  },
  observers: {
    order(value: BusOrder | null) {
      if (!value?.selection) return;
      const departure = value.selection.departureAt;
      const arrival = value.selection.arrivalAt;
      this.setData({
        date: tripDate(departure), start: chinaTime(departure).slice(-5),
        end: arrival && Number.isFinite(Date.parse(arrival)) ? chinaTime(arrival).slice(-5) : '',
      });
      void this.loadTickets();
    },
  },
  lifetimes: {
    detached() {
      this.setData({ epoch: this.data.epoch + 1, tickets: [], labels: [], qrSize: 0 });
    },
  },
  methods: {
    async loadTickets() {
      const order = this.properties.order as BusOrder;
      if (!order?.id) return;
      const epoch = this.data.epoch + 1;
      const ticketed = order.status === 'PAID' && order.paymentStatus === 'PAID';
      const showBoarding = ticketed && !order.suspension
        && order.inventoryStatus !== 'RELEASED' && order.remainingSeats !== 0;
      const who = token();
      this.setData({
        epoch, ticketed, showBoarding, loading: showBoarding, tickets: [], labels: [], qrSize: 0, index: 0,
        ticketError: '', ticketNote: '', rideState: ticketed ? rideState(order, []) : '',
      });
      if (!showBoarding) return;
      try {
        const result = await request<{ tickets: RideTicket[] }>(`/orders/bus/${encodeURIComponent(order.id)}/tickets`);
        if (epoch !== this.data.epoch || who !== token()) return;
        this.setData({
          tickets: result.tickets, labels: result.tickets.map(t => t.name),
          rideState: rideState(order, result.tickets), loading: false,
        });
        const available = result.tickets.findIndex(t => !!t.qr);
        this.selectTicket(Math.max(0, available));
      } catch (error) {
        if (epoch === this.data.epoch && who === token()) {
          this.setData({ loading: false, ticketError: message(error) });
        }
      }
    },
    selectTicket(index: number) {
      const ticket = this.data.tickets[index];
      const epoch = this.data.epoch;
      const who = token();
      const matrix = ticket?.qr;
      const layout = matrix ? qrLayout(matrix, 168) : null;
      this.setData({
        index, qrSize: layout?.pixels || 0, ticketNote: !ticket ? '暂未出票'
          : states[ticket.state] || '乘车码暂不可用',
      }, () => {
        if (this.data.epoch !== epoch || token() !== who || this.data.index !== index || !matrix || !layout) return;
        drawTicketQr(wx.createCanvasContext('paidRideCode', this), matrix, layout.scale);
      });
    },
    pick(e: WechatMiniprogram.PickerChange) { this.selectTicket(Number(e.detail.value)); },
    copyNumber() {
      const order = this.properties.order as BusOrder;
      if (order.orderNo) wx.setClipboardData({
        data: order.orderNo,
        success: () => wx.showToast?.({ title: '订单号已复制', icon: 'success' }),
      });
    },
    copyTransaction() {
      const order = this.properties.order as BusOrder;
      if (order.transactionId) wx.setClipboardData({
        data: order.transactionId,
        success: () => wx.showToast?.({ title: '交易单号已复制', icon: 'success' }),
      });
    },
    station() {
      const order = this.properties.order as BusOrder;
      wx.navigateTo({ url: '/pages/bus-station-guide/index?id=' + encodeURIComponent(order.selection.routeId)
        + '&stationId=' + encodeURIComponent(order.selection.from.id) });
    },
    service() { wx.navigateTo({ url: '/pages/customer-contact/index' }); },
    toggle() { this.setData({ expanded: !this.data.expanded }); },
    action(e: WechatMiniprogram.BaseEvent) { this.triggerEvent(String(e.currentTarget.dataset.name)); },
  },
});
