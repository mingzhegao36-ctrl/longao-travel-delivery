import { tradeNumber } from './cloud-order-numbers.js';
import { maskedTraveller } from './travellers.service.js';
import type { BusOrder } from './bus-orders.service.js';
import type { CloudOrder } from './cloud-bus-order-types.js';

export function passengerSuspension(order: CloudOrder) {
  if (!order.suspension) return undefined;
  const message = order.paymentStatus === 'PAID' || order.paymentStatus === 'REFUNDED'
    ? '班次已取消，已付款项按原单核对。可在本单售后查看退款进度。'
    : order.paymentStatus === 'CLOSED' ? '本单已关闭，无待付票款。' : '正在核对原支付单，确认后更新订单。';
  return { state: 'SUSPENDED', confirmedAt: order.suspension.confirmedAt, message };
}

export function busOrderSummary(order: BusOrder | CloudOrder, refundedSeats: number) {
  const passengerCount = order.passengers.length;
  const remainingSeats = order.status === 'PAID' && order.inventoryStatus !== 'RELEASED'
    ? Math.max(0, passengerCount - refundedSeats) : 0;
  return {
    id: order.id,
    orderNo: order.orderNo,
    createdAt: order.createdAt,
    routeName: order.selection.routeName,
    fromName: order.selection.from.name,
    toName: order.selection.to.name,
    departureAt: order.selection.departureAt,
    passengerCount,
    ...('suspension' in order && order.suspension ? { suspended: true } : {}),
    refundedSeats,
    remainingSeats,
    status: order.status,
    paymentStatus: order.paymentStatus,
    inventoryStatus: order.inventoryStatus,
    closeReason: order.closeReason,
    paymentMode: order.paymentMode,
    amountDueFen: order.amountDueFen,
  };
}

export function cloudOrderView(order: CloudOrder) {
  const { ownerId, ...rest } = order;
  return {
    ...rest,
    orderNo: tradeNumber(order.id),
    aftersalesEnabled: process.env.CLOUD_BUS_AFTERSALES_ENABLED === 'true',
    suspension: passengerSuspension(order),
    serverTime: new Date().toISOString(),
    paymentEnabled: process.env.CLOUD_TICKETING_ENABLED === 'true' && process.env.WECHAT_PAY_ENABLED === 'true',
    passengers: order.passengers.map(maskedTraveller),
  };
}
