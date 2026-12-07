import { scenarioSubscriptions } from '../../utils/subscriptions';
import { confirmOrderCancellation } from '../../utils/order-cancel';
import { openRefundRules, closeRefundRules } from '../../utils/refund-rules';
import { ApiError, message, request, token, localPreview } from '../../utils/session';
import type { BusOrder } from '../../utils/bus-orders';
import { initialOrderData, orderPresentation, countdownView, orderActions, type OrderPaymentResult } from '../../utils/bus-order-model';
Page({
  closeRefundRules() { closeRefundRules(this); },
  _id: '', _epoch: 0, _timer: null as ReturnType<typeof setInterval> | null,
  _countdownTimer: null as ReturnType<typeof setInterval> | null,
  _countdownGeneration: 0, _countdownLeft: 0, _countdownAt: 0, _countdownElapsed: 0,
  _countdownToken: '',
  _confirmingCancel: false,
  _activeLoadEpoch: null as number | null,
  data: initialOrderData(localPreview()),
  onLoad(options: Record<string, string | undefined>) { this._id = options.id || ''; },
  onShow() {
    void this.load();
    if (this._timer) clearInterval(this._timer);
    this._timer = setInterval(() => {
      if (this.data.order?.status === 'SUBMITTED' && !this.data.loading && !this._confirmingCancel) {
        void this.load(true);
      }
    }, 5000);
  },
  onHide() {
    scenarioSubscriptions.clear(this);
    this._epoch++;
    this._confirmingCancel = false;
    this.stopCountdown();
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    this.setData({
      passengerRows: [], contactDisplay: '',
      tripDisplay: { route: '', from: '', to: '', address: '', guidance: '' },
      order: null, busy: false, loading: false, canPay: false, canCancel: false,
      actionError: '', queryNotice: '', remainingText: '',
    });
  },
  onUnload() { this.onHide(); },
  async load(silent: unknown = false) {
    if (this.data.busy || (silent === true && this._activeLoadEpoch === this._epoch)) return;
    const epoch = ++this._epoch, startedToken = token();
    if (silent !== true) this.stopCountdown();
    if (silent !== true)
      this.setData({ loading: true, order: null, canPay: false, canCancel: false, error: '', needsLogin: !startedToken });
    if (!startedToken) {
      this.onHide();
      this.setData({ loading: false });
      return;
    }
    this._activeLoadEpoch = epoch;
    try {
      const order = await request<BusOrder>(`/orders/bus/${encodeURIComponent(this._id)}/recover`, 'POST');
      if (epoch !== this._epoch || token() !== startedToken) return;
      this.present(order);
    } catch (error) {
      // A request started under another account must not leave its error on the current page.
      if (epoch === this._epoch && token() === startedToken)
        this.setData({ error: message(error), needsLogin: error instanceof ApiError && error.status === 401 });
    } finally {
      if (this._activeLoadEpoch === epoch) this._activeLoadEpoch = null;
      if (epoch === this._epoch)
        this.setData({ loading: false });
    }
  },
  present(order: BusOrder) {
    const { left, view } = orderPresentation(order, this.data.local, this.data.actionError);
    this.setData(view);
    this.startCountdown(left);
    const epoch = this._epoch;
    if (!this.data.local && this.data.canPay && !this.data.busy) {
      void scenarioSubscriptions.prefetch(this, 'BUS_PURCHASE', () => epoch === this._epoch && this.data.canPay);
    } else scenarioSubscriptions.clear(this);
  },
  stopCountdown() {
    this._countdownGeneration++;
    if (this._countdownTimer !== null) clearInterval(this._countdownTimer);
    this._countdownTimer = null;
  },
  startCountdown(left: number) {
    this.stopCountdown();
    if (this.data.order?.status !== 'SUBMITTED') return;
    this._countdownLeft = Number.isFinite(left) ? left : 0;
    this._countdownAt = Date.now();
    this._countdownElapsed = 0;
    this._countdownToken = token();
    this.updateCountdown();
    if (this._countdownLeft <= 0 || !this.data.order) return;
    const generation = this._countdownGeneration;
    this._countdownTimer = setInterval(() => {
      if (generation === this._countdownGeneration) this.updateCountdown();
    }, 1000);
  },
  updateCountdown() {
    if (token() !== this._countdownToken) {
      this.onHide();
      return;
    }
    if (this.data.order?.status !== 'SUBMITTED') {
      this.stopCountdown();
      return;
    }
    this._countdownElapsed = Math.max(this._countdownElapsed, Date.now() - this._countdownAt);
    const left = Math.max(0, this._countdownLeft - this._countdownElapsed);
    this.setData(countdownView(this.data.order, this.data.local, left));
    if (left === 0) this.stopCountdown();
  },
  async act(action: 'simulate-pay' | 'cancel' | 'recover') {
    if (this.data.busy || !this.data.order) return;
    const epoch = ++this._epoch, startedToken = token();
    this.setData({ busy: true, actionError: '' });
    try {
      const order = await request<BusOrder>(`/orders/bus/${encodeURIComponent(this._id)}/${action}`, 'POST');
      if (epoch === this._epoch && token() === startedToken) {
        this.present(order);
        if (action === 'cancel' && order.status === 'CANCELLED') wx.showToast?.({ title: '订单已取消', icon: 'success' });
      }
    } catch (error) {
      if (epoch !== this._epoch || token() !== startedToken) return;
      this.setData({ actionError: message(error) + '；正在核对原单结果，请勿另建订单。' });
      try {
        const order = await request<BusOrder>(`/orders/bus/${encodeURIComponent(this._id)}/recover`, 'POST');
        if (epoch === this._epoch && token() === startedToken)
          this.present(order);
      } catch { /* Retain the uncertainty message and recovery button. */ }
    } finally {
      if (epoch === this._epoch)
        this.setData({ busy: false });
    }
  },
  async pay() {
    if (this._countdownTimer !== null) this.updateCountdown();
    if (!this.data.canPay || !this.data.order || this.data.busy) return;
    if (this.data.order?.paymentMode === 'LOCAL_SIMULATION') {
      await this.act('simulate-pay');
      return;
    }
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({ busy: true, canPay: false, canCancel: false, actionError: '' });
    try {
      const choice = scenarioSubscriptions.consume(this, 'BUS_PURCHASE', startedToken, () => epoch === this._epoch);
      if (choice) await choice;
      if (epoch !== this._epoch || token() !== startedToken) return;
      const result = await request<OrderPaymentResult>(`/orders/bus/${encodeURIComponent(this._id)}/payment`, 'POST');
      if (epoch !== this._epoch || token() !== startedToken) return;
      this.present(result.order);
      if (result.parameters)
        await wx.requestPayment(result.parameters);
    } catch (error) {
      if (epoch === this._epoch && token() === startedToken) {
        this.setData({ actionError: message(error) + '；以服务端核对结果为准，请勿重复下单。' });
      }
    } finally {
      if (epoch === this._epoch && token() === startedToken) {
        try {
          const order = await request<BusOrder>(`/orders/bus/${encodeURIComponent(this._id)}/recover`, 'POST');
          if (epoch === this._epoch && token() === startedToken)
            this.present(order);
        }
        catch {
          if (epoch === this._epoch && token() === startedToken && this.data.order?.status === 'SUBMITTED') {
            this.setData({
              canPay: false,
              canCancel: false,
              actionError: '',
              queryNotice: '请点“查询订单状态”查看付款结果。',
            });
          }
        }
        if (epoch === this._epoch)
          this.setData({ busy: false });
      }
    }
  },
  cancelOrder() { return confirmOrderCancellation.call(this); },
  recover() { void this.act('recover'); },
  suspension() {
    const url = this.data.local
      ? '/pages/suspensions/index'
      : '/pages/refunds/index?orderId=' + encodeURIComponent(this._id);
    wx.navigateTo({ url });
  },
  tickets() {
    if (orderActions(this.data.order, this.data.local).paid) {
      wx.navigateTo({ url: `/pages/bus-tickets/index?id=${encodeURIComponent(this._id)}` });
    }
  },
  refunds() {
    if (orderActions(this.data.order, this.data.local).refunds) {
      wx.navigateTo({ url: '/pages/refunds/index?orderId=' + encodeURIComponent(this._id) });
    }
  },
  corrections() {
    if (orderActions(this.data.order, this.data.local).paid) {
      wx.navigateTo({ url: `/pages/corrections/index?orderId=${encodeURIComponent(this._id)}` });
    }
  },
  care() {
    if (orderActions(this.data.order, this.data.local).care) {
      wx.navigateTo({ url: `/pages/bus-care/index?orderId=${encodeURIComponent(this._id)}` });
    }
  },
  rebook() {
    if (orderActions(this.data.order, this.data.local).paid) openRefundRules(this, 'rebooking');
  },
  orders() {
    wx.switchTab({ url: '/pages/orders/index' });
  },
  login() {
    wx.navigateTo({ url: '/pages/login/index?returnTo=order' });
  },
  home() {
    wx.switchTab({ url: '/pages/home/index' });
  },
});
