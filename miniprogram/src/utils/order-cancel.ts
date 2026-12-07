import { message, token } from './session';
import type { BusOrder } from './bus-orders';
interface CancelPage {
  _epoch: number;
  _confirmingCancel: boolean;
  data: { order: BusOrder | null; canCancel: boolean; busy: boolean };
  setData(value: { actionError: string }): void;
  act(action: 'cancel' | 'recover'): Promise<void>;
}
export async function confirmOrderCancellation(this: CancelPage) {
    const order = this.data.order;
    if (!this.data.canCancel || this.data.busy || this._confirmingCancel || !order) return;
    if (order.closeReason) { await this.act('recover'); return; }
    this._confirmingCancel = true;
    const epoch = this._epoch;
    const session = token();
    try {
      const result = await wx.showModal({
        title: '取消订单', content: '取消后将释放当前预留座位，确认取消吗？', confirmText: '确认取消',
      });
      if (epoch !== this._epoch || session !== token() || this.data.order?.id !== order.id) return;
      if (result.confirm && this.data.canCancel && !this.data.busy) {
        this._confirmingCancel = false;
        await this.act('cancel');
      }
    } catch (error) {
      if (epoch === this._epoch && session === token()) this.setData({ actionError: message(error) });
    } finally {
      if (epoch === this._epoch) this._confirmingCancel = false;
    }
  }
