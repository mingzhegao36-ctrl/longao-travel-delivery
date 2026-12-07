import { scenarioSubscriptions } from './subscriptions';
import { ApiError, localPreview, message, request, token } from './session';
import { newRequestKey } from './bus-orders';
import { refundQuoteActions } from './refund-auto-quote';
import { initialRefundData, refundReasonError, refundStorageKeys, type Refund } from './refunds';
const { storage } = refundStorageKeys(localPreview);
interface RefundSubmitPage {
  epoch: number;
  quoteSession: string;
  orderId: string;
  data: typeof initialRefundData;
  setData(value: Partial<typeof initialRefundData>): void;
  onHide(): void;
  endAction(epoch: number): void;
  present(refund: Refund): void;
}
export async function submitRefund(this: RefundSubmitPage) {
    const {board, quote, reason} = this.data;
    if (this.data.busy || this.data.pending || this.data.pendingChange || this.data.quoteLoading || !board?.user || !quote) {
      return;
    }
    if (this.quoteSession && this.quoteSession !== token()) { this.onHide(); return; }
    const reasonError = refundReasonError(reason);
    this.setData({reasonError});
    if (reasonError) {
      return;
    }
    if (board.mode !== 'WECHAT_PAY' && board.mode !== 'LOCAL_SIMULATION') {
      this.setData({error: '退款模式尚未确认，请刷新后重试'});
      return;
    }
    const epoch = ++this.epoch;
    const session = token();
    const pending = {orderId: this.orderId, requestKey: newRequestKey()};
    this.setData({busy: true, error: ''});
    try {
      const choice = scenarioSubscriptions.consume(this, 'BUS_REFUND', session, () => epoch === this.epoch);
      if (choice) await choice;
      if (epoch !== this.epoch || session !== token()) return;
      wx.setStorageSync(storage(board.actorId), pending);
      this.setData({ pending });
      const result = await request<Refund>(`/refunds/orders/${encodeURIComponent(this.orderId)}/apply`, 'POST', {
        ticketIds: this.data.selected, reason, priceToken: quote.priceToken, requestKey: pending.requestKey,
      });
      if (epoch !== this.epoch || session !== token()) {
        return;
      }
      wx.removeStorageSync(storage(board.actorId));
      this.setData({pending: null, quote: null, quoteLines: [], selected: []});
      refundQuoteActions.notify(wx.showToast);
      this.present(result);
    } catch (e) {
      if (epoch === this.epoch && session === token()) {
        if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
          wx.removeStorageSync(storage(board.actorId));
          this.setData({pending: null, quote: null, quoteLines: [], quoteError: '请重新获取费用后提交'});
        }
        this.setData({error: message(e) + (this.data.pending ? '；结果未知，请先查询原申请。' : '')});
      }
    } finally {
      this.endAction(epoch);
    }
  }
