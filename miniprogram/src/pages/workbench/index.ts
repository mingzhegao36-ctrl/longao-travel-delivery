import { ApiError, type Dashboard, type ModuleItem, type Profile, type RecordItem, message, openLogin, request, token } from '../../utils/session';
Page({
  _epoch: 0,
  data: { loading: true, error: '', needsLogin: false, profile: null as Profile | null, modules: [] as ModuleItem[], recent: [] as RecordItem[], stats: [] as { label: string; value: string }[], notice: '' },
  onShow() { void this.load(); },
  onHide() {
    this._epoch++;
    this.setData({ profile: null, modules: [], recent: [], stats: [], notice: '', error: '', loading: false });
  },
  onUnload() { this.onHide(); },
  async load() {
    const epoch = ++this._epoch;
    this.setData({ loading: true, error: '', needsLogin: !token(), profile: null, modules: [], recent: [], stats: [], notice: '' });
    if (!token()) { this.setData({ loading: false }); return; }
    const startedToken = token();
    try {
      const result = await request<Dashboard>('/workbench');
      if (epoch !== this._epoch) return;
      if (token() !== startedToken) {
        this.setData({ needsLogin: !token(), error: token() ? '登录身份已变化，请重新加载工作台' : '' });
        return;
      }
      wx.setNavigationBarColor?.({
        frontColor: result.profile.role === 'DRIVER' ? '#000000' : '#000000',
        backgroundColor: result.profile.role === 'DRIVER' ? '#FFFFFF' : '#ffffff',
      });
      if (result.profile.role === 'USER') {
        wx.switchTab({ url: '/pages/home/index' });
        return;
      }
      if (result.profile.role === 'ADMIN') {
        this.setData({ error: '管理功能请在电脑端办理' });
        return;
      }
      this.setData({
        ...result,
        modules: result.profile.demo ? result.modules : result.modules.filter(item => item.available),
        notice: result.profile.demo ? result.notice : '',
      });
      wx.setNavigationBarTitle({ title: `${result.profile.roleName}工作台` });
    } catch (error) {
      if (epoch !== this._epoch || (token() && token() !== startedToken)) return;
      this.setData({ error: message(error), needsLogin: error instanceof ApiError && error.status === 401 });
    }
    finally { if (epoch === this._epoch) this.setData({ loading: false }); }
  },
  login() { openLogin(); },
  openModule(event: WechatMiniprogram.BaseEvent) {
    const item = this.data.modules.find(m => m.key === event.currentTarget.dataset.key);
    if (!item?.available) { wx.showToast({ title: this.data.notice || '当前账号未获此权限', icon: 'none' }); return; }
    if (item.key.startsWith('bus-care-')) { wx.navigateTo({url:'/pages/bus-care/index'}); return; }
    if (item.key.startsWith('trip-changes-')) { wx.navigateTo({url:'/pages/trip-changes/index'}); return; }
    if (item.key.startsWith('operations-') || ['support','vehicles','merchants','aftercare'].includes(item.key)) { wx.navigateTo({url:'/pages/operations/index'}); return; }
    if (item.key.startsWith('fulfillment-')) { wx.navigateTo({url:'/pages/fulfillment/index'}); return; }
    if (['finance','statements'].includes(item.key)) { wx.navigateTo({url:'/pages/finance/index'}); return; }
    if (item.key.indexOf('suspensions-')===0) { wx.navigateTo({url:'/pages/suspensions/index'}); return; }
    if (item.key.indexOf('checkin-')===0) { wx.navigateTo({url:'/pages/checkin/index'}); return; }
    if (item.key.indexOf('refunds-')===0) { wx.navigateTo({url:'/pages/refunds/index'}); return; }
    if (item.key.indexOf('corrections-')===0) { wx.navigateTo({url:'/pages/corrections/index'}); return; }
    if (item.key === 'catalog') { wx.navigateTo({ url: '/pages/catalog-manage/index' }); return; }
    if (item.key === 'journeys') { wx.switchTab({ url: '/pages/orders/index' }); return; }
    if (item.key === 'travellers') { wx.navigateTo({ url: '/pages/travellers/index' }); return; }
    if (['dispatch','tasks','exceptions','merchant-dispatch'].includes(item.key)) { wx.navigateTo({ url: '/pages/dispatch/index' }); return; }
    wx.navigateTo({ url: `/pages/module/index?key=${encodeURIComponent(item.key)}` });
  },
  openRecord(event: WechatMiniprogram.BaseEvent) {
    if (['dispatch','tasks','exceptions','merchant-dispatch'].includes(String(event.currentTarget.dataset.module))) { wx.navigateTo({ url: '/pages/dispatch/index' }); return; }
    wx.navigateTo({ url: `/pages/module/index?key=${encodeURIComponent(String(event.currentTarget.dataset.module))}&id=${encodeURIComponent(String(event.currentTarget.dataset.id))}` });
  },
  profile() { wx.switchTab({ url: '/pages/profile/index' }); },
  home() { wx.switchTab({ url: '/pages/home/index' }); },
});
