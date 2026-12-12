export interface Station {
  city?: string;
  deleted?: boolean;
  latitude?: number; longitude?: number;
  salesPaused?: boolean;
  id: string;
  name: string;
  address: string;
  guidance: string;
  enabled: boolean;
  version: number;
}
export interface Fare { fromId: string; toId: string; fareFen: number }
export interface Route {
  draft?: Pick<Route, 'name' | 'stationIds' | 'intervalFares' | 'travelMinutes'>;
  travelMinutes?: number[];
  available?: boolean;
  deleted?: boolean;
  publicBookingEnabled?: boolean;
  hiddenFromPublic?: boolean;
  salesPaused?: boolean;
  id: string;
  name: string;
  stationIds: string[];
  intervalFares: Fare[];
  enabled: boolean;
  version: number;
}
export interface StopTime { stationId: string; arrivalAt: string; departureAt: string }
export interface Trip {
  cancelledAt?: string;
  hasOrders?: boolean;
  driverLabel?: string;
  routePlan?: { name: string; stationIds?: string[]; intervalFares?: Fare[] };

  suspension?: { confirmedAt: string; reason: string };
  salesPaused?: boolean;
  vehiclePlate?: string;
  id: string;
  routeId: string;
  departureAt: string;
  capacity: number;
  fareFen: number;
  stopTimes: StopTime[];
  enabled: boolean;
  version: number;
  segments?: { occupied: number; remaining: number }[];
}
export interface SaleSettings {
  presaleDays: number;
  cutoffMinutes: number;
  batchLimit: number;
  version: number;
}
export interface Catalog {
  archivedRouteNames?: Record<string, string>;
  archivedStationNames?: Record<string, string>;
  saleSettings?: SaleSettings;
  stations: Station[];
  routes: Route[];
  trips: Trip[];
}
export type Kind = 'stations' | 'routes' | 'trips';
export type CatalogItem = Station | Route | Trip;
export interface Ticket {
  refundableFen?: number;
  careRefundedFen?: number;
  id: string;
  nameMasked: string;
  ticketType: string;
  unitFareFen: number;
  state: string;
}
export interface Order {
  id: string;
  orderNo: string;
  transactionId?: string;
  createdAt: string;
  routeName: string;
  tripId: string;
  departureAt: string;
  passengerCount: number;
  paymentReview?: 'ORDER_NOT_EXIST' | 'LATE_PAYMENT' | 'PAID_AFTER_CLOSE';
  amountDueFen: number;
  refundedFen: number;
  status: string;
  paymentStatus: string;
  inventoryStatus: string;
  fulfillmentStatus: string;
}
export interface OrderDetail extends Order {
  rebookings?: {
    refundId: string;
    refundState: string;
    refundFen: number;
    feeFen: number;
    source: Order;
    target: Order;
  }[];
  tickets: Ticket[];
  passengers: { nameMasked: string; documentType: string; documentNumberMasked: string }[];
  contact: { nameMasked: string; phoneMasked: string };
  events: { action: string; created_at: string }[];
  paymentState: string;
  paymentDeadline?: string;
  paymentReceipt?: { paidAt: string; amountFen: number; transactionTail: string } | null;
  canApply: boolean;
  canWaiveRefundFee?: boolean;
  canResolvePayment?: boolean;
  canCare?: boolean;
  missingReviewAt?: string;
  unticketedRefundId?: string;
}
export interface RefundLine {
  ticketId: string;
  nameMasked: string;
  paidFen: number;
  feeFen: number;
  refundFen: number;
  rate: number;
}
export interface Refund {
  feePolicy?: 'ADMIN_FULL' | 'ADMIN_CUSTOM';
  id: string;
  orderNo?: string;
  orderId: string;
  state: string;
  version: number;
  amountFen: number;
  feeFen: number;
  lines: RefundLine[];
  reason: string;
  createdAt: string;
  requestedBy?: string;
  executionPolicy?: 'OWNER_WEB_CONFIRMED_V1' | 'SELF_SERVICE_V1';
  reviewedBy?: string;
  reviewReason?: string;
  manualReviewReason?: string;
  executedBy?: string;
  missingAt?: number;
  kind?: 'UNTICKETED_PAYMENT' | 'TRIP_SUSPENSION' | 'SUSPENSION_FEE_RETURN' | 'ADMIN_FEE_RETURN' | 'REBOOKING' | 'JOURNEY_CARE';
  providerState?: 'CLOSED' | 'ABNORMAL' | 'PROCESSING' | 'SUCCESS';
  replacedAttempts?: { closedAt: string; replacedAt: string; actor: string; reason: string }[];
}
export interface RefundDetail {
  feeReturn?: { lines: RefundLine[]; children: Pick<Refund, 'id' | 'state' | 'amountFen'>[] };
  canWaiveRefundFee?: boolean;
  refund: Refund;
  originalPaidFen: number;
  succeededFen: number;
  inFlightFen: number;
  canReview: boolean;
  canExecute: boolean;
  executionMode: 'OWNER_CONFIRMED' | 'INDEPENDENT' | null;
}
export interface RefundQuote {
  feePolicy?: 'STANDARD' | 'ADMIN_FULL' | 'ADMIN_CUSTOM';
  priceToken: string;
  amountFen: number;
  feeFen: number;
  lines: RefundLine[];
}
export interface Page<T> { items: T[]; nextCursor: string | null }
export const money = (fen: number) => '¥' + (fen / 100).toFixed(2);
export const chinaTime = (value: string) => value
  ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—';
const labels: Record<string, string> = {
  REQUESTED: '待受理', QUOTED: '已报价', AWAITING_PAYMENT: '待付款', BOOKED: '已预订',
  IN_SERVICE: '服务中', COMPLETED: '已完成', PROPOSED: '待乘客确认', ACCEPTED: '乘客已同意', CARE_PENDING: '途中售后处理中',
  SUBMITTED: '待付款', PAID: '已付款', CANCELLED: '已取消', EXPIRED: '已到期',
  PENDING: '待审核', COORDINATION: '待协调', APPROVED: '待执行', PROCESSING: '退款处理中',
  SUCCEEDED: '退款成功', REJECTED: '已驳回', WITHDRAWN: '已撤回', REVIEW: '异常待核对',
  ISSUED: '已出票', REFUND_PENDING: '退款占用', REFUNDED: '已退票', CHECKED_IN: '已核销',
  OPEN: '待回复', ANSWERED: '已回复',
  HELD: '预留', SOLD: '已售占座', RELEASED: '已释放', NOT_OPEN: '未发起', CLOSED: '已关闭',
  UNCONFIRMED: '未确认', READY: '待支付', UNKNOWN: '结果未知', SENDING: '提交中', CLOSING: '关单中',
};
// Display labels for order history. New server actions are shown verbatim until translated.
const orderEventLabels: Record<string, string> = {
  FEE_RETURN_APPROVED: '核准补退手续费',
  FEE_RETURN_RECEIPT_RECORDED: '登记微信已退手续费',
  SUBMITTED_AND_HELD: '创建订单并预留座位',
  WECHAT_PREPAY_PREPARED: '已准备微信支付',
  WECHAT_PAID_TICKETS_ISSUED: '支付成功并出票',
  CLOSED_NEVER_OPENED_CANCEL: '取消未支付订单',
  CLOSED_NEVER_OPENED_EXPIRE: '未支付订单超时关闭',
  TRUSTED_CLOSE_RELEASED: '确认关单并释放座位',
  PAID_AFTER_CLOSE: '关单后收到付款，待核对',
  LATE_PAYMENT: '超时收到付款，待核对',
  PAYMENT_ORDER_NOT_EXIST_REVIEW: '支付单未查到，待核对',
  REFUND_APPLIED: '申请退票',
  REFUND_FEE_WAIVED_APPLIED: '申请免手续费退票',
  REFUND_CUSTOM_AMOUNT_APPLIED: '申请指定金额退款',
  REFUND_WITHDRAWN: '撤回退票申请',
  REFUND_TICKETS_WITHDRAWN: '撤回部分票券的退票申请',
  REFUND_APPROVE: '退票审核通过',
  REFUND_REJECT: '退票审核驳回',
  REFUND_FEE_WAIVED_APPROVED: '已批准免手续费退票',
  REFUND_CUSTOM_AMOUNT_APPROVED: '已批准指定金额退款',
  REFUND_SUCCEEDED: '退款完成',
  ZERO_REFUND_TICKETS_VOID: '零金额退票，票券已作废',
  CLOUD_TICKET_CHECKED_IN: '核销验票',
  INCIDENT_REGISTERED: '登记运行异常',
  CARE_PROPOSED: '拟定途中售后方案',
  CARE_ACCEPTED: '乘客同意售后方案',
  CARE_REJECTED: '乘客拒绝售后方案',
  CARE_REFUND_SUCCEEDED: '途中售后退款完成',
  TRIP_SUSPENDED: '登记整班停运',
  REBOOK_CANCELLED: '取消改签',
};

export function orderEventLabel(action: string) {
  return Object.prototype.hasOwnProperty.call(orderEventLabels, action) ? orderEventLabels[action] : action;
}

export const status = (value: string) => labels[value] || value;
// Display-only colour group for status tags; carries no business meaning.
const tones: Record<string, 'ok' | 'warn' | 'bad' | 'info'> = {
  PAID: 'ok', SUCCEEDED: 'ok', ISSUED: 'ok', CHECKED_IN: 'ok', SOLD: 'ok',
  SUBMITTED: 'info', PENDING: 'warn', COORDINATION: 'warn', APPROVED: 'info', PROCESSING: 'info',
  READY: 'info', SENDING: 'info', CLOSING: 'info', HELD: 'info', REFUND_PENDING: 'warn',
  REVIEW: 'bad', UNKNOWN: 'bad', REJECTED: 'bad',
};
export const tone = (value: string) => 'tag ' + (tones[value] || '');

export function refundKindLabel(kind?: string) {
  const names: Record<string, string> = {
    UNTICKETED_PAYMENT: '已收款未出票，原款退回',
    TRIP_SUSPENSION: '公司停运，全额退款',
    ADMIN_FEE_RETURN: '补退手续费',
    SUSPENSION_FEE_RETURN: '公司停运，补退已扣手续费',
    REBOOKING: '改签原票退款',
    JOURNEY_CARE: '途中异常售后退款',
  };
  return kind ? names[kind] || '其他退款' : '普通退票';
}

export interface AdminUserBase {
  id: string;
  nickname: string;
  avatarUrl: string;
  realName: string;
  phone: string;
  realNameMasked: string;
  hasBoundPhone: boolean;
  phoneMasked: string;
  enabled: boolean;
  roles: string[];
  isDriver?: boolean;
  isStaffLinked: boolean;
  updatedAt: string;
}
interface UserTotals {
  paidFen: number;
  refundedFen: number;
  orderCount: number;
  paidOrderCount: number;
  travellerCount: number;
  lastOrderAt: string | null;
}
export type AdminUser = AdminUserBase & UserTotals;
const documentLabels: Record<string, string> = {
  CN_ID: '居民身份证', HK_ID: '香港证件', MO_ID: '澳门证件', TW_ID: '台湾证件', PASSPORT: '护照',
};
export const documentTypeLabel = (type: string) => documentLabels[type] || type;

export interface AdminUserTraveller {
  name: string;
  phone: string;
  id: string;
  isSelf: boolean;
  nameMasked: string;
  documentType: string;
  documentNumberMasked: string;
  phoneMasked: string;
  birthDate?: string;
  identityState?: string;
  locked: boolean;
}
export interface AdminUserDetail {
  user: AdminUserBase & { profileVersion: number; canToggleStatus: boolean };
  stats: UserTotals & { unreadableTravellerCount?: number; supportTicketCount: number; refundCount: number };
  travellers: AdminUserTraveller[];
  orders: Omit<Order, 'tripId' | 'inventoryStatus' | 'fulfillmentStatus'>[];
  refunds: (Pick<Refund, 'id' | 'orderId' | 'state' | 'amountFen' | 'feeFen' | 'createdAt'> & { orderNo: string; kind: string | null })[];
  supportTickets: { id: string; subject: string; orderId: string; state: string; updatedAt: string }[];
}
