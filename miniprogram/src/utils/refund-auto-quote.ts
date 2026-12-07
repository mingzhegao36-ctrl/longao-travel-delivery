import { request, token, message } from './session';
import { initialRefundData, refundQuoteData, refundReasonError, type Quote } from './refunds';

interface RefundPage {
  data: typeof initialRefundData;
  orderId: string;
  epoch: number;
  quoteEpoch: number;
  quoteSession: string;
  setData(value: Partial<typeof initialRefundData>): void;
  quote(): Promise<void>;
  onHide(): void;
}

export const refundQuoteActions = {
  notify(toast: typeof wx.showToast) { toast?.({ title: '退票申请已提交', icon: 'success' }); },
  field(this: RefundPage, e: WechatMiniprogram.Input) {
    const key = String(e.currentTarget.dataset.key);
    if (key === 'reason') {
      this.setData({
        reason: e.detail.value,
        reasonError: this.data.reasonError ? refundReasonError(e.detail.value) : '',
      });
    } else if (key === 'reviewReason') {
      this.setData({
        reviewReason: e.detail.value,
        reviewReasonError: this.data.reviewReasonError ? refundReasonError(e.detail.value, '审核原因') : '',
      });
    }
  },

  async choose(this: RefundPage, event: { detail: { value: string[] } }) {
    const { selection, busy, pending, pendingChange } = this.data;
    if (busy || pending || pendingChange || !selection || selection.tripSuspended) return;
    const tickets = (selection.tickets || []).map(ticket => ({
      ...ticket, checked: ticket.available && event.detail.value.includes(ticket.id),
    }));
    this.setData({
      selection: { ...selection, tickets },
      selected: tickets.filter(ticket => ticket.checked).map(ticket => ticket.id),
    });
    await this.quote();
  },
  async quote(this: RefundPage) {
    const { busy, pending, pendingChange, selection, detail, board, selected } = this.data;
    if (busy || pending || pendingChange || detail || !board?.user || !selection || selection.tripSuspended) return;
    const epoch = this.epoch;
    const generation = ++this.quoteEpoch;
    const session = token();
    this.quoteSession = session;
    this.setData({ quote: null, quoteLines: [], amount: '', fee: '', quoteError: '', quoteLoading: false });
    if (!this.orderId || !session || !selected.length) return;
    this.setData({ quoteLoading: true });
    const current = () => epoch === this.epoch && generation === this.quoteEpoch && session === token();
    try {
      const quote = await request<Quote>('/refunds/orders/' + encodeURIComponent(this.orderId) + '/quote', 'POST', {
        ticketIds: [...selected],
      });
      if (current()) this.setData(refundQuoteData(quote));
    } catch (error) {
      if (current()) this.setData({ quoteError: message(error) });
    } finally {
      if (epoch === this.epoch && generation === this.quoteEpoch && !token()) {
        this.onHide();
        this.setData({ needsLogin: true });
      } else if (current()) {
        this.setData({ quoteLoading: false });
      }
    }
  },
};
