import { localPreview, loginDemo, loginWechat, message, request, type Profile } from '../../utils/session';
interface Account { id: string; name: string; role: string; roleName: string }
const destinations: Record<string, { route: string; fallback: string; tab?: boolean }> = {
  'staff-confirm': { route: 'pages/staff-confirm/index', fallback: '/pages/staff-confirm/index' },
  home: { route: 'pages/home/index', fallback: '/pages/home/index', tab: true },
  'account-profile': { route: 'pages/account-profile/index', fallback: '/pages/account-profile/index' },
  'account-settings': { route: 'pages/account-settings/index', fallback: '/pages/account-settings/index' },
  'account-phone': { route: 'pages/account-phone/index', fallback: '/pages/account-phone/index' },
  'shipping-address': { route: 'pages/shipping-address/index', fallback: '/pages/shipping-address/index' },
  'about': { route: 'pages/about/index', fallback: '/pages/about/index' },
  'customer-contact': { route: 'pages/customer-contact/index', fallback: '/pages/customer-contact/index' },
  'business-cooperation': { route: 'pages/business-cooperation/index', fallback: '/pages/business-cooperation/index' },
  'agreements': { route: 'pages/agreements/index', fallback: '/pages/agreements/index' },
  'merchant-join': { route: 'pages/merchant-join/index', fallback: '/pages/merchant-join/index' },
  'coupon-center': { route: 'pages/coupon-center/index', fallback: '/pages/coupon-center/index' },
  'feedback': { route: 'pages/feedback/index', fallback: '/pages/feedback/index' },
  travellerEdit: { route: 'pages/traveller-edit/index', fallback: '/pages/travellers/index' },
  booking: { route: 'pages/bus-book/index', fallback: '/pages/bus/index' },
  order: { route: 'pages/bus-order/index', fallback: '/pages/orders/index', tab: true },
  tickets: { route: 'pages/bus-tickets/index', fallback: '/pages/orders/index', tab: true },
  refunds: { route: 'pages/refunds/index', fallback: '/pages/refunds/index' },
  orders: { route: 'pages/orders/index', fallback: '/pages/orders/index', tab: true },
  travellers: { route: 'pages/travellers/index', fallback: '/pages/travellers/index' },
  profile: { route: 'pages/profile/index', fallback: '/pages/profile/index', tab: true },
  workbench: { route: 'pages/workbench/index', fallback: '/pages/workbench/index' },
  bus: { route: 'pages/bus/index', fallback: '/pages/bus/index' },
  query: { route: 'pages/bus-query/index', fallback: '/pages/bus/index' },
};
Page({
  _returnTo: '',
  _office: false,
  _refundOrderId: '',
  _epoch: 0,
  data: { consented: false, loading: true, busy: false, activeAccount: '', showExtra: false, error: '', local: localPreview(), accounts: [] as Account[], extra: [] as Account[], wechatConfigured: false },
  onLoad(options: Record<string, string | undefined>) {
    this._office = options.office === '1';
    const pages = getCurrentPages();
    const previous = pages[pages.length - 2]?.route;
    const requested = options?.returnTo || '';
    this._returnTo = Object.keys(destinations).includes(requested)
      ? requested
      : Object.keys(destinations).find(key => destinations[key].route === previous) || '';
    if (this._returnTo === 'refunds') {
      this._refundOrderId = options?.orderId || '';
    }
    void this.load();
  },
  onShow() {
    if (!this.data.loading && !this.data.accounts.length && !this.data.wechatConfigured) void this.load();
  },
  onHide() {
    this._epoch++;
    this.setData({ loading: false });
  },
  onUnload() { this._epoch++; },
  complete(profile?: Pick<Profile, 'role'>) {
    const pages = getCurrentPages();
    const business = profile?.role === 'MERCHANT' || profile?.role === 'DRIVER';
    const requested = destinations[this._returnTo];
    const target = (!requested || (this._returnTo === 'workbench' && !business))
      ? (business ? destinations.workbench : destinations.home) : requested;
    const fallback = () => {
      const options = {
        url: this._returnTo === 'refunds' && this._refundOrderId
          ? target.fallback + '?orderId=' + encodeURIComponent(this._refundOrderId) : target.fallback,
        fail: () => this.setData({ error: '登录成功，页面暂未打开，请返回首页继续' }),
      };
      if (target.tab) wx.switchTab(options);
      else wx.redirectTo(options);
    };
    if (pages.length > 1 && pages[pages.length - 2].route === target.route) {
      wx.navigateBack({ fail: fallback });
    } else fallback();
  },
  async load() {
    const epoch = ++this._epoch;
    this.setData({ loading: true, error: '' });
    try {
      const options = await request<{ demo: boolean; wechatConfigured: boolean }>('/auth/options');
      const accounts = options.demo && localPreview() ? await request<Account[]>('/auth/demo-accounts') : [];
      if (epoch !== this._epoch) return;
      const visible = accounts.filter(account => account.role !== 'ADMIN'
        && (!this._office || account.role !== 'USER'));
      const primary = ['USER', 'MERCHANT', 'DRIVER'].map(role => visible.find(account => account.role === role))
        .filter((account): account is Account => !!account);
      this.setData({
        accounts: primary,
        extra: visible.filter(account => !primary.some(item => item.id === account.id)),
        wechatConfigured: options.wechatConfigured,
      });
    } catch (error) { if (epoch === this._epoch) this.setData({ error: message(error) }); }
    finally { if (epoch === this._epoch) this.setData({ loading: false }); }
  },
  async enter(event: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    const epoch = this._epoch;
    this.setData({ busy: true, activeAccount: String(event.currentTarget.dataset.id), error: '' });
    try {
      const profile = await loginDemo(String(event.currentTarget.dataset.id));
      if (epoch === this._epoch) this.complete(profile);
    }
    catch (error) { if (epoch === this._epoch) this.setData({ error: message(error) }); }
    finally { this.setData({ busy: false, activeAccount: '' }); }
  },
  changeConsent(event: WechatMiniprogram.CheckboxGroupChange) {
    this.setData({ consented: event.detail.value.includes('agree') });
  },
  async wechat() {
    if (!this.data.consented) {
      this.setData({ error: '请先阅读并同意用户服务协议和隐私政策' });
      return;
    }
    if (this.data.busy) return;
    const epoch = this._epoch;
    this.setData({ busy: true, error: '' });
    try {
      const profile = await loginWechat();
      if (epoch === this._epoch) this.complete(profile);
    }
    catch (error) { if (epoch === this._epoch) this.setData({ error: message(error) }); }
    finally { this.setData({ busy: false, activeAccount: '' }); }
  },
  toggleExtra() { if (!this.data.busy) this.setData({ showExtra: !this.data.showExtra }); },
  home() { wx.switchTab({ url: '/pages/home/index' }); },
});
