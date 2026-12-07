import { request, token, message, ApiError, openLogin } from '../../utils/session';
import { chinaTime } from '../../utils/bus-orders';
import { price } from '../../utils/catalog';
import { dialCustomerService } from '../../utils/customer-service';
import { rebookingInstructions, openRefundRules, closeRefundRules } from '../../utils/refund-rules';

interface RecordView {
  id: string;
  targetOrderId: string;
  refundId: string;
  state: string;
  refundState: string;
  targetDepartureAt: string;
  newFareFen: number;
  refundFen: number;
  feeFen: number;
  canCancel: boolean;
}
interface Context { records: RecordView[] }
const states: Record<string, string> = {
  AWAITING_PAYMENT: '等待新票付款', REFUND_PENDING: '新票已确认，原票退款办理中',
  COMPLETED: '改签办理完成', CANCELLED: '已取消，原票退票申请已撤回',
  COORDINATION: '需要客服核对两笔订单',
};

Page({
  orderId: '', epoch: 0, session: '',
  pending: null as Record<string, unknown> | null,
  data: {
    loading: false, busy: false, ready: false, needsLogin: false, error: '',
    refundRulesMode: '', rebookingInstructions,
    context: null as Context | null,
    rows: [] as (RecordView & { label: string; departure: string; newFare: string; refund: string; fee: string })[],
  },
  onLoad(query: Record<string, string | undefined>) { this.orderId = query.orderId || ''; },
  onShow() { void this.load(); },
  onHide() {
    this.epoch++;
    this.setData({ ready: false, busy: false, loading: false, context: null, rows: [], refundRulesMode: '' });
  },
  onUnload() { this.onHide(); this.pending = null; },
  login() { openLogin(); },
  contact() { dialCustomerService(); },
  showRefundRules() { openRefundRules(this); },
  closeRefundRules() { closeRefundRules(this); },
  // Old direct handler calls cannot create or retry a new rebooking.
  quote() { openRefundRules(this, 'rebooking'); },
  submit() { openRefundRules(this, 'rebooking'); },
  async load() {
    if (this.data.busy) return;
    const who = token();
    const epoch = ++this.epoch;
    if (who !== this.session) this.pending = null;
    this.session = who;
    this.setData({ loading: true, ready: false, needsLogin: !!this.orderId && !who,
      error: '', context: null, rows: [] });
    if (!this.orderId || !who) {
      this.setData({ loading: false });
      return;
    }
    try {
      const context = await request<Context>('/rebookings/orders/' + encodeURIComponent(this.orderId));
      if (epoch !== this.epoch || who !== token()) return;
      this.setData({ context, ready: true, rows: context.records.map(record => ({
        ...record, label: states[record.state] || '待核对', departure: chinaTime(record.targetDepartureAt),
        newFare: price(record.newFareFen), refund: price(record.refundFen), fee: price(record.feeFen),
      })) });
    } catch (error) {
      if (epoch === this.epoch && who === token()) {
        this.setData({ error: message(error), needsLogin: error instanceof ApiError && error.status === 401 });
      }
    } finally {
      if (epoch === this.epoch) this.setData({ loading: false });
    }
  },
  async recover(event: { currentTarget: { dataset: { id: string; action: string } } }) {
    if (!this.data.ready || this.data.busy || token() !== this.session) return;
    const { id, action } = event.currentTarget.dataset;
    if (!['recover', 'cancel'].includes(action)
      || !this.data.rows.some(row => row.id === id && (action !== 'cancel' || row.canCancel))) return;
    const who = token();
    const epoch = ++this.epoch;
    this.setData({ busy: true, error: '' });
    let refresh = false;
    try {
      await request('/rebookings/' + encodeURIComponent(id) + '/' + action, 'POST');
      if (epoch === this.epoch && who === token()) refresh = true;
    } catch (error) {
      if (epoch === this.epoch && who === token()) this.setData({ error: message(error) + '；可核对原办理结果。' });
    } finally {
      if (epoch === this.epoch) this.setData({ busy: false });
    }
    if (refresh) await this.load();
  },
  openOrder(event: { currentTarget: { dataset: { id: string } } }) {
    const id = event.currentTarget.dataset.id;
    if (this.data.ready && this.data.rows.some(row => row.targetOrderId === id)) {
      wx.navigateTo({ url: '/pages/bus-order/index?id=' + encodeURIComponent(id) });
    }
  },
  refunds() {
    if (this.orderId) wx.navigateTo({ url: '/pages/refunds/index?orderId=' + encodeURIComponent(this.orderId) });
    else wx.switchTab({ url: '/pages/orders/index' });
  },
});
