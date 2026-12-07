import { price } from '../../utils/catalog';
import { ApiError, localPreview, message, onSessionChange, request, token } from '../../utils/session';
import { chinaTime, orderStatus, type OrderSummary } from '../../utils/bus-orders';

const categories = [
  { key: 'bus', title: '直通车票' },
  { key: 'rental', title: '租车订单' },
  { key: 'freight', title: '运货订单' },
  { key: 'charter', title: '旅游包车' },
];

function previewLabel(value: string | undefined) {
  if (!value)
    return '';
  return localPreview() ? value.replace(/\((?:本机联调(?:夹具)?|时刻测试夹具)\)/g, '') : value;
}
Page({
  _epoch: 0,
  _visible: false,
  _unsubscribe: null as (() => void) | null,
  data: {
    categories,
    selected: categories[0].key,
    selectedTitle: categories[0].title,
    unavailable: false,
    loading: false, error: '', needsLogin: false,
    orders: [] as (OrderSummary & { departure: string })[],
    nextCursor: '', loadingMore: false
  },
  onLoad() {
    this._unsubscribe = onSessionChange(() => {
      this.clearOrders();
      if (this._visible && token()) void this.load();
    });
  },
  onShow() {
    this._visible = true;
    void this.load();
  },
  onHide() {
    this._visible = false;
    this.clearOrders();
  },
  select(event: WechatMiniprogram.BaseEvent) {
    const category = categories.find(item => item.key === event.currentTarget.dataset.key);
    if (!category) return;
    if (category.key !== 'bus') {
      this.clearOrders(category);
      return;
    }
    this.setData({ selected: category.key, selectedTitle: category.title, unavailable: false });
    void this.load();
  },
  clearOrders(category?: typeof categories[number]) {
    const unavailable = (category?.key ?? this.data.selected) !== 'bus';
    this._epoch++;
    this.setData({
      ...(category && { selected: category.key, selectedTitle: category.title }),
      unavailable, orders: [], error: '', nextCursor: '',
      loading: false, loadingMore: false, needsLogin: !unavailable && !token()
    });
  },
  onUnload() {
    this._unsubscribe?.();
    this._unsubscribe = null;
    this.onHide();
  },
  async load() {
    if (this.data.selected !== 'bus') {
      this.clearOrders();
      return;
    }
    const epoch = ++this._epoch, startedToken = token();
    this.setData({
      loading: true, error: '', needsLogin: !startedToken, orders: [], nextCursor: '', loadingMore: false
    });
    if (!startedToken) {
      this.setData({
        loading: false
      });
      return;
    }
    try {
      const result = await request<{
        orders: OrderSummary[];
        nextCursor: string;
      }>('/orders/bus');
      if (epoch !== this._epoch || token() !== startedToken)
        return;
      this.setData({
        orders: result.orders.map(o => ({
          ...o, displayRoute: previewLabel(o.routeName), displayFrom: previewLabel(o.fromName), displayTo: previewLabel(o.toName), statusText: orderStatus(o), departure: chinaTime(o.departureAt), total: o.amountDueFen == null ? '待确认（旧订单）' : '¥' + price(o.amountDueFen)
        })), nextCursor: result.nextCursor
      });
    }
    catch (error) {
      if (epoch === this._epoch && !token() && error instanceof ApiError && error.status === 401) {
        await this.load();
        return;
      }
      if (epoch === this._epoch && token() === startedToken)
        this.setData({
          error: message(error), needsLogin: error instanceof ApiError && error.status === 401
        });
    }
    finally {
      if (epoch === this._epoch && token() === startedToken)
        this.setData({
          loading: false
        });
    }
  },
  async more() {
    if (!this.data.nextCursor || this.data.loadingMore || this.data.selected !== 'bus')
      return;
    const epoch = this._epoch, startedToken = token();
    this.setData({
      loadingMore: true, error: ''
    });
    try {
      const result = await request<{
        orders: OrderSummary[];
        nextCursor: string;
      }>(`/orders/bus?before=${encodeURIComponent(this.data.nextCursor)}`);
      if (epoch !== this._epoch || token() !== startedToken)
        return;
      this.setData({
        orders: [...this.data.orders, ...result.orders.map(o => ({
            ...o, displayRoute: previewLabel(o.routeName), displayFrom: previewLabel(o.fromName), displayTo: previewLabel(o.toName), statusText: orderStatus(o), departure: chinaTime(o.departureAt), total: o.amountDueFen == null ? '待确认（旧订单）' : '¥' + price(o.amountDueFen)
          }))], nextCursor: result.nextCursor
      });
    }
    catch (error) {
      if (epoch === this._epoch && !token() && error instanceof ApiError && error.status === 401) {
        await this.load();
        return;
      }
      if (epoch === this._epoch && token() === startedToken)
        this.setData({
          error: message(error)
        });
    }
    finally {
      if (epoch === this._epoch && token() === startedToken)
        this.setData({
          loadingMore: false
        });
    }
  },
  async onPullDownRefresh() {
    try { await this.load(); }
    finally { wx.stopPullDownRefresh?.(); }
  },
  login() {
    wx.navigateTo({
      url: '/pages/login/index?returnTo=orders'
    });
  },
  bus() {
    wx.navigateTo({
      url: '/pages/bus/index'
    });
  },
  open(event: WechatMiniprogram.BaseEvent) {
    wx.navigateTo({
      url: `/pages/bus-order/index?id=${encodeURIComponent(String(event.currentTarget.dataset.id))}`
    });
  },
});
