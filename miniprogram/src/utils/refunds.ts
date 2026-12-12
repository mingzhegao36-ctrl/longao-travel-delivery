import {price} from './catalog';
import { refundSummary } from './refund-rules';

export function refundLoginUrl(orderId: string) {
  return '/pages/login/index?returnTo=refunds' + (orderId ? '&orderId=' + encodeURIComponent(orderId) : '');
}

export function refundStorageKeys(local: () => boolean) {
  const key = (kind: string, actor: string) =>
    'longao.refund.' + kind + '.' + (local() ? 'local' : 'remote') + '.v1:' + actor;
  return {
    storage: (actor: string) => key('pending', actor),
    changeStorage: (actor: string) => key('withdrawal', actor),
  };
}

export interface Line {
  ticketId: string;
  nameMasked: string;
  paidFen: number;
  feeFen: number;
  refundFen: number;
  rate: number;
  appliedAt: string;
}
export interface Refund {
  feePolicy?: 'STANDARD' | 'ADMIN_FULL' | 'ADMIN_CUSTOM';
  kind?: 'UNTICKETED_PAYMENT' | 'TRIP_SUSPENSION' | 'SUSPENSION_FEE_RETURN';
  tripSuspended?: boolean;
  id: string;
  orderId: string;
  version: number;
  state: string;
  lines: Line[];
  withdrawnLines?: (Line & {withdrawnAt: string})[];
  amountFen: number;
  feeFen: number;
  createdAt: string;
  reason: string;
  reviewReason?: string;
  lastError?: string;
}
export interface Board {
  mode?: string;
  actorId: string;
  user: boolean;
  canReview: boolean;
  canExecute: boolean;
  refunds: Refund[];
}
export interface Selection {
  refunds?: Refund[];
  nextCursor?: string | null;
  tripSuspended?: boolean;
  routeName: string;
  originDepartureAt: string;
  departureAt: string;
  tickets: {id: string; nameMasked: string; paidFen: number; available: boolean; checked?: boolean; state: string}[];
}
export interface Quote {
  lines: Line[];
  withdrawnLines?: (Line & {withdrawnAt: string})[];
  amountFen: number;
  feeFen: number;
  needsCoordination: boolean;
  priceToken: string;
}
export const states: Record<string, string> = {
  PENDING: '待公司审核',
  COORDINATION: '需客服协调陪同',
  APPROVED: '审核通过，待退款执行',
  PROCESSING: '退款处理中，座位保留',
  SUCCEEDED: '退款成功，座位已释放',
  REJECTED: '审核未通过',
  SUPERSEDED: '因停运转全额退款',
  WITHDRAWN: '已撤回',
  REVIEW: '退款异常，待公司核对',
};
export function refundQuoteData(quote: Quote) {
  return {
    quote,
    amount: price(quote.amountFen),
    fee: price(quote.feeFen),
    quoteLines: quote.lines.map(line => ({
      id: line.ticketId, name: line.nameMasked, paid: price(line.paidFen),
      fee: price(line.feeFen), refund: price(line.refundFen), rate: line.rate,
    })),
  };
}
export function refundReasonError(value: string, label: '退票原因' | '审核原因' = '退票原因'): string {
  if (!value.trim()) {
    return '请填写' + label;
  }
  if (value.length > 200) {
    return label + '不能超过200字';
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    return label + '不能包含换行或控制字符';
  }
  return '';
}

export const initialRefundData = {
  refundRulesMode: '', refundSummary,
  quoteLoading: false, quoteError: '',
  loading: false,
  busy: false,
  error: '',
  needsLogin: false,
  needsOrder: false,
  board: null as Board | null,
  selection: null as Selection | null,
  selected: [] as string[],
  quote: null as Quote | null,
  quoteLines: [] as {id: string; name: string; paid: string; fee: string; refund: string; rate: number}[],
  amount: '',
  fee: '',
  origin: '',
  reason: '',
  reasonError: '',
  reviewReason: '',
  reviewReasonError: '',
  rows: [] as {id: string; state: string; stateText: string; amount: string; created: string; orderId: string}[],
  detail: null as Refund | null,
  detailStateText: '',
  detailHeadline: '',
  detailHint: '',
  detailKindText: '',
  detailCreated: '',
  infoExpanded: false,
  eventsExpanded: false,
  rulesExpanded: false,
  nextCursor: '' as string,
  withdrawTicketIds: [] as string[],
  withdrawChoices: [] as {id: string; name: string; rate: number; checked: boolean}[],
  withdrawHistory: [] as {id: string; name: string; at: string}[],
  pendingChange: null as {requestKey: string; refundId: string} | null,
  detailAmount: '',
  detailFee: '',
  events: [] as {text: string; at: string; actor: string}[],
  pending: null as {requestKey: string; orderId: string} | null,
};

export function refundActionError(message: string, action: string, status?: number): string {
  if (action === 'approve' || action === 'reject') {
    if (status !== undefined && status >= 400 && status < 500) {
      return message;
    }
    return message + '；审核结果尚未确认，请刷新原申请状态后再操作。';
  }
  if (action === 'recover') {
    return message + '；查询未完成，请稍后查询同一申请。';
  }
  return message + '；请查询原申请状态，勿重新发起另一笔退款。';
}

export function refundEventText(action: string): string {
  const labels: Record<string, string> = {
    APPLIED: '提交申请',
    WITHDRAWN: '用户撤回申请',
    TICKETS_WITHDRAWN: '用户撤回部分票券',
    APPROVE: '审核批准',
    REJECT: '审核拒绝',
    EXECUTION_PREPARED: '发起退款',
    REFUND_SUCCEEDED: '确认退款成功',
    RESULT_REVIEW: '结果异常待核对',
  };
  return labels[action] || action;
}

export function resetRefundHistory() {
  return {
    quoteLoading: false, quoteError: '', amount: '', fee: '',
    board: null, selection: null, selected: [], quote: null, quoteLines: [],
    detail: null, detailHeadline: '', detailHint: '', detailKindText: '', detailCreated: '',
    detailAmount: '', detailFee: '', detailStateText: '',
    infoExpanded: false, eventsExpanded: false, rulesExpanded: false,
    events: [], rows: [], pending: null, pendingChange: null,
    withdrawTicketIds: [], withdrawChoices: [], withdrawHistory: [], nextCursor: '',
  };
}
function rowsFor(refunds: Refund[], formatTime: (s: string) => string) {
  return refunds.map(r => ({
    id: r.id, state: r.state, stateText: refundStatus(r),
    amount: price(r.amountFen), created: formatTime(r.createdAt), orderId: r.orderId,
  }));
}
function storedPending(value: unknown): Partial<{ requestKey: string; refundId: string; orderId: string }> {
  return value && typeof value === 'object' ? value : {};
}
export function refundBoardData(board: Board, orderId: string, saved: unknown, change: unknown, format: (s: string) => string) {
  const a = storedPending(saved);
  const b = storedPending(change);
  return {
    board, needsOrder: !orderId, nextCursor: '',
    rows: rowsFor(board.refunds.filter(r => !orderId || r.orderId === orderId), format),
    pending: typeof a.requestKey === 'string' && typeof a.orderId === 'string'
      ? { requestKey: a.requestKey, orderId: a.orderId } : null,
    pendingChange: typeof b.requestKey === 'string' && typeof b.refundId === 'string'
      ? { requestKey: b.requestKey, refundId: b.refundId } : null,
  };
}
export function refundHistoryPage(page: Selection, previous: typeof initialRefundData.rows,
  append: boolean, format: (s: string) => string) {
  if (!page.refunds) return { rows: previous, nextCursor: '' };
  const base = append ? previous : [];
  const ids = new Set(base.map(r => r.id));
  const more = rowsFor(page.refunds, format).filter(r => !ids.has(r.id));
  return { rows: [...base, ...more], nextCursor: page.nextCursor || '' };
}

export function refundStatus(r: Refund) {
  if (r.kind) {
    const label = r.kind === 'UNTICKETED_PAYMENT' ? '未出票原款退款'
      : r.kind === 'SUSPENSION_FEE_RETURN' ? '停运手续费补退' : '停运全额退款';
    return label + ' · ' + (r.state === 'SUCCEEDED' ? '已退回' : states[r.state] || r.state);
  }
  return r.tripSuspended ? '班次停运，请核对停运退款' : states[r.state] || r.state;
}

export function refundDetailData(
  r: Refund,
  rows: typeof initialRefundData.rows,
  events: {actor_id: string; action: string; created_at: string}[],
  formatTime: (value: string) => string,
) {
  return {
    detail: r,
    ...refundProgress(r),
    detailCreated: formatTime(r.createdAt),
    infoExpanded: false,
    eventsExpanded: false,
    withdrawTicketIds: [],
    withdrawChoices: r.lines.map(l => ({id: l.ticketId, name: l.nameMasked, rate: l.rate, checked: false})),
    withdrawHistory: (r.withdrawnLines || []).map(l => ({
      id: l.ticketId, name: l.nameMasked, at: formatTime(l.withdrawnAt),
    })),
    detailStateText: r.kind ? refundStatus(r) : r.tripSuspended
      ? '班次已停运；本单状态：' + (states[r.state] || r.state).replace('，座位已释放', '，请核对停运退款进度')
      : states[r.state] || r.state,
    detailAmount: price(r.amountFen),
    detailFee: price(r.feeFen),
    rows: rows.map(row => row.id === r.id
      ? {...row, amount: price(r.amountFen), state: r.state, stateText: refundStatus(r)} : row),
    events: events.map(e => ({actor: e.actor_id, text: refundEventText(e.action), at: formatTime(e.created_at)})),
  };
}

export function refundProgress(refund: Refund) {
  const headlines: Record<string, string> = {
    PENDING: '审核中', COORDINATION: '待客服协调', APPROVED: '待退款', PROCESSING: '退款处理中',
    SUCCEEDED: '退款成功', REJECTED: '申请未通过', SUPERSEDED: '已转停运退款',
    WITHDRAWN: '申请已撤回', REVIEW: '退款待核对',
  };
  const hints: Record<string, string> = {
    PENDING: '等待审核，尚未退款', COORDINATION: '需客服核对儿童陪同安排',
    APPROVED: '审核已通过，尚未退款', PROCESSING: '退款结果尚未确认',
    REVIEW: '请等待平台核对，请勿重复申请',
    WITHDRAWN: '未退款、未收取手续费，原座位保留',
    SUPERSEDED: '请查看对应的停运退款进度',
  };
  return {
    detailHeadline: headlines[refund.state] || '状态待确认',
    detailHint: refund.tripSuspended && !refund.kind
      ? '班次已停运，请同时核对停运退款进度' : hints[refund.state] || '',
    detailKindText: refund.kind === 'UNTICKETED_PAYMENT' ? '未出票原款退款'
      : refund.kind === 'TRIP_SUSPENSION' ? '停运全额退款'
      : refund.kind === 'SUSPENSION_FEE_RETURN' ? '停运手续费补退' : '直通车退票',
  };
}
