import { localPreview } from './session';
import { type Station } from './catalog';
export { partnerSource } from './partner';
export interface Selection {
  bookingAccess?: 'PUBLIC' | 'TEST_ONLY' | 'CLOSED';
  dataMode?: string;
  bookingEnabled?: boolean;
  paymentEnabled?: boolean;
  vehiclePlate?: string | null;
  tripId: string;
  routeId: string;
  routeName: string;
  departureAt: string;
  arrivalAt?: string;
  originDepartureAt?: string;
  serverTime?: string;
  cutoffAt: string;
  referenceFareFen: number;
  from: Station;
  to: Station;
  selectionVersion: string;
  remaining: number;
}
export interface Pricing {
  manualPassengerIds?: string[];
  grossFen?: number;
  discountFen?: number;
  discountRuleVersion?: string;
  ruleVersion: string;
  rideDate: string;
  totalFen: number;
  seatCount: number;
  childCount: number;
  adultCompanionCount: number;
  remaining?: number;
  tickets: {
    passengerId: string;
    name: string;
    ticketType: string;
    eligibleCompanion: boolean;
    unitFareFen: number;
    grossFareFen?: number;
    discountFen?: number;
    companionId: string | null;
  }[];
}
export function intermediateRefundNotice(selection: Selection, serverTime?: string) {
  const origin = Date.parse(selection.originDepartureAt || '');
  const departure = Date.parse(selection.departureAt);
  if (!Number.isFinite(origin) || !(departure > origin)) return '';
  if (Date.parse(serverTime || '') >= departure) return '上车站已发车，不再受理退票。';
  return '可在上车站发车前全额退票。上车站发车时间为北京时间 ' + chinaTime(selection.departureAt) + '。';
}
export interface BusOrder {
  aftersalesEnabled?: boolean;
  paymentEnabled?: boolean;
  paymentResumable?: boolean;
  suspension?: {
    state: string;
    message: string;
    amountFen: number;
  };
  refundedSeats?: number;
  refundedFen?: number;
  remainingSeats?: number;
  serverTime?: string;
  paymentMode?: string;
  paymentId?: string;
  closeReason?: string;
  id: string;
  orderNo: string;
  transactionId?: string;
  createdAt: string;
  status: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  inventoryStatus: string;
  amountDueFen: number | null;
  pricing?: Pricing;
  reservation?: {
    seats: number;
    paymentDeadline: string;
    segments: {
      fromId: string;
      toId: string;
    }[];
  };
  selection: Selection;
  manualPassengerIds?: string[];
  passengers: {
    id?: string;
    name: string;
    documentNumberMasked?: string;
    birthDate?: string;
    isSelf?: boolean;
  }[];
  contact: {
    name: string;
    phone: string;
  };
}
export interface OrderSummary {
  suspended?: boolean;
  paymentEnabled?: boolean;
  amountDueFen: number | null;
  id: string;
  orderNo: string;
  routeName: string;
  fromName: string;
  toName: string;
  departureAt: string;
  passengerCount: number;
  remainingSeats?: number;
  refundedSeats?: number;
  inventoryStatus?: string;
  status: string;
  createdAt: string;
  paymentStatus?: string;
  closeReason?: string;
  paymentMode?: string;
}
export function journeySeats(order: OrderSummary): number {
  if (order.suspended || order.status !== 'PAID' || order.inventoryStatus === 'RELEASED') return 0;
  return order.remainingSeats ?? Math.max(0, order.passengerCount - (order.refundedSeats ?? 0));
}

interface PaymentState {
  suspended?: boolean;
  suspension?: BusOrder['suspension'];
  inventoryStatus?: string;
  refundedSeats?: number;
  remainingSeats?: number;
  status: string;
  paymentStatus?: string;
  closeReason?: string;
  paymentMode?: string;
  paymentEnabled?: boolean;
}

export function orderStatus(order: PaymentState): string {
  if (order.paymentStatus === 'REFUNDED') return '未出票 · 已全额退款';
  if (order.status === 'PAID') {
    if (order.suspension || order.suspended) return '班次已停运';
    if (order.inventoryStatus === 'RELEASED' || order.remainingSeats === 0) return '已退票';
    if (order.refundedSeats) return '部分已退票';
    return '已出票';
  }
  if (order.status === 'CANCELLED') {
    return '已取消';
  }
  if (order.status === 'EXPIRED') {
    return '已过期关闭';
  }
  if (order.status === 'REVIEW') {
    return order.paymentStatus === 'PAID' ? '已收款 · 待人工核对' : '结果异常 · 待人工核对';
  }
  if (order.closeReason) {
    return '关闭处理中 · 座位保留';
  }
  if (order.paymentStatus === 'PENDING') {
    return '支付结果待核对 · 座位保留';
  }
  if (order.paymentMode === 'LOCAL_SIMULATION') {
    return '待付款 · 本地预留';
  }
  if (order.paymentMode === 'WECHAT_PAY') {
    return '待确认微信付款结果 · 座位保留';
  }
  if (order.paymentEnabled === true) {
    return '待付款 · 座位已预留';
  }
  if (order.paymentEnabled === false) {
    return '座位已预留 · 暂未开放支付';
  }
  return '座位已预留 · 支付能力待确认';
}

export function orderPaymentNotice(order: PaymentState): string {
  if (order.paymentStatus === 'REFUNDED') return '原订单未出票，票款已按原支付渠道全额退回。';
  if (order.status === 'REVIEW' && order.paymentStatus === 'PAID') {
    return '微信收款已确认，车票待人工核对，请勿重复付款。';
  }
  if (order.paymentMode === 'LOCAL_SIMULATION') {
    return '此支付操作不扣款。';
  }
  if (order.paymentEnabled === true || order.paymentMode === 'WECHAT_PAY' || order.status === 'PAID') {
    return '';
  }
  if (order.paymentEnabled === false) {
    return '当前尚未开放支付，请稍后核对订单状态；此页面不是乘车凭证。';
  }
  return '支付能力待确认，请核对原订单；此页面不是乘车凭证。';
}

export interface BookingParams {
  tripId: string;
  fromId: string;
  toId: string;
}
export interface Pending extends BookingParams {
  partnerScene?: string;
  rejected?: boolean;
  requestKey: string;
}
export function bookingUrl(p: BookingParams) { return `/pages/bus-book/index?tripId=${encodeURIComponent(p.tripId)}&fromId=${encodeURIComponent(p.fromId)}&toId=${encodeURIComponent(p.toId)}`; }
export function selectionQuery(p: BookingParams) { return `tripId=${encodeURIComponent(p.tripId)}&fromId=${encodeURIComponent(p.fromId)}&toId=${encodeURIComponent(p.toId)}`; }
function key(userId: string) { return `longao.bus.pending.v1:${localPreview() ? 'local' : 'remote'}:${userId}`; }
export function readPending(userId: string): Pending | null {
  const value = wx.getStorageSync(key(userId)) as Pending | undefined;
  return value && [
    'tripId', 'fromId', 'toId', 'requestKey'
  ].every(k => typeof (value as unknown as Record<string, unknown>)[k] === 'string') ? value : null;
}
export function writePending(userId: string, pending: Pending) { wx.setStorageSync(key(userId), pending); }
export function clearPending(userId: string, requestKey: string) {
  if (readPending(userId)?.requestKey === requestKey) wx.removeStorageSync(key(userId));
}
export function withBookingKey(url: string, key?: string) {
  if (!key) return url;
  return url + (url.includes('?') ? '&' : '?') + 'bookingKey=' + encodeURIComponent(key);
}

export function newRequestKey() { return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`; }
export function chinaTime(iso: string) { return new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' '); }
