import { chinaTime, intermediateRefundNotice, orderStatus, orderPaymentNotice, type BusOrder } from './bus-orders';
import { price } from './catalog';
function displayLabel(value: string | undefined, local: boolean) {
  if (!value) return '';
  if (!local) return value;
  return value.replace(/^本机联调虚构/, '')
    .replace(/\((?:本机联调(?:夹具)?|时刻测试夹具)\)/g, '');
}

export function initialOrderData(local: boolean) {
  return {
    refundRulesMode: '',
    tripDisplay: { route: '', from: '', to: '', address: '', guidance: '' },
    passengerRows: [] as BusOrder['passengers'],
    contactDisplay: '',
    paymentNotice: '',
    queryNotice: '',
    refundNotice: '',
    reviewSeatNotice: '',
    loading: true,
    busy: false,
    actionError: '',
    statusText: '',
    canPay: false,
    canCancel: false,
    local,
    remainingText: '',
    needsLogin: false,
    error: '',
    order: null as BusOrder | null,
    departure: '',
    created: '',
    phone: '',
    fare: '',
    total: '',
    ticketRows: [] as {
      name: string;
      label: string;
      amount: string;
      companion: string;
    }[]
  };
}

const latePaymentNotice = '已临近支付截止，无法新发起微信支付，请取消后重新选班。';

export function orderPresentation(order: BusOrder, local: boolean, actionError: string) {
  const left = order.reservation && order.serverTime
    ? Math.max(0, Date.parse(order.reservation.paymentDeadline) - Date.parse(order.serverTime)) : 0;
  const localPayment = local && order.paymentMode === 'LOCAL_SIMULATION';
  const wechatPayment = !local && order.paymentMode !== 'LOCAL_SIMULATION'
    && order.paymentEnabled === true;
  const lateFirstPayment = wechatPayment && order.paymentMode === 'NOT_CONNECTED'
    && left > 0 && left < 75000;
  // An existing prepay intent may reopen only the server-confirmed original cashier.
  const awaitingQuery = wechatPayment && order.paymentMode === 'WECHAT_PAY'
    && order.status === 'SUBMITTED' && order.paymentResumable !== true;
  const view = {
    error: '',
    actionError: order.status === 'SUBMITTED' ? actionError : '',
    needsLogin: false,
    queryNotice: awaitingQuery
      ? '微信收银台暂未就绪，原订单和座位继续保留。请点“查询订单状态”核对原单进度，无需重新下单。'
      : '',
    order,
    tripDisplay: {
      route: displayLabel(order.selection.routeName, local),
      from: displayLabel(order.selection.from?.name, local),
      to: displayLabel(order.selection.to?.name, local),
      address: local && order.selection.from?.address === '本机隔离测试虚构地址'
        ? '地址待提供' : order.selection.from?.address || '地址待提供',
      guidance: local && /模拟器联调夹具/.test(order.selection.from?.guidance || '')
        ? '' : order.selection.from?.guidance || '',
    },
    passengerRows: (order.passengers || []).map(person => ({
      ...(person.id && order.manualPassengerIds?.includes(person.id) ? { manualIdentityRequired: true } : {}),
      ...person, name: displayLabel(person.name, local),
    })),
    contactDisplay: local && order.contact.name === '虚构预览联系人'
      ? '演示联系人' : order.contact.name,
    paymentNotice: lateFirstPayment ? latePaymentNotice : localPayment ? '' : orderPaymentNotice(order),
    refundNotice: intermediateRefundNotice(order.selection, order.serverTime),
    reviewSeatNotice: order.status === 'REVIEW' && order.paymentStatus === 'PAID'
      ? ({ HELD: '原座位仍保留', RELEASED: '原座位已释放' } as Record<string, string>)[order.inventoryStatus] || '座位状态待核对'
      : '',
    statusText: orderStatus(order),
    canPay: !order.suspension && order.status === 'SUBMITTED' && !order.closeReason
      && (localPayment || wechatPayment) && !lateFirstPayment && !awaitingQuery && left > 0,
    canCancel: !order.suspension && order.status === 'SUBMITTED' && !!order.reservation,
    remainingText: '',
    total: order.amountDueFen === null ? '待确认' : price(order.amountDueFen),
    ticketRows: (order.pricing?.tickets || []).map(ticket => ({
      name: displayLabel(ticket.name, local),
      label: ticket.ticketType === 'CHILD_HALF' ? '儿童半价' : '成人票',
      amount: price(ticket.unitFareFen),
      companion: displayLabel(order.pricing?.tickets.find(person => person.passengerId === ticket.companionId)?.name || '', local),
    })),
    departure: chinaTime(order.selection.departureAt),
    created: chinaTime(order.createdAt),
    phone: order.contact.phone.slice(0, 3) + '****' + order.contact.phone.slice(-4),
    fare: price(order.selection.referenceFareFen),
  };
  return { left, view };
}

export function remainingTimeLabel(left: number) {
  const seconds = Math.ceil(left / 1000);
  return seconds >= 60
    ? '剩余 ' + Math.floor(seconds / 60) + '分' + seconds % 60 + '秒'
    : seconds > 0 ? '剩余 ' + seconds + '秒' : '付款截止已到，核对支付或关单结果';
}

export function countdownView(order: BusOrder, local: boolean, left: number) {
  const late = !local && order.paymentEnabled && order.paymentMode === 'NOT_CONNECTED' && left < 75000;
  return {
    remainingText: remainingTimeLabel(left),
    ...(late ? { canPay: false, paymentNotice: latePaymentNotice } : {}),
    ...(left === 0 ? { canPay: false } : {}),
  };
}

export function orderActions(order: BusOrder | null, local: boolean) {
  const paid = order?.status === 'PAID';
  return {
    paid,
    refunds: paid || order?.paymentStatus === 'PAID' || order?.paymentStatus === 'REFUNDED',
    care: paid && (local || !!order.aftersalesEnabled),
  };
}

export interface OrderPaymentResult {
  order: BusOrder;
  parameters: {
    timeStamp: string;
    nonceStr: string;
    package: string;
    signType: 'RSA';
    paySign: string;
  } | null;
}
