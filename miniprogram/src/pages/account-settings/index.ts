import { ApiError, type Profile, localPreview, token, request, logout, message, openLogin } from '../../utils/session';
Page({
  _epoch: 0,
  data: { profile: null as Profile | null, local: localPreview(), loading: false, busy: false, error: '' },
  onShow() { void this.load(); },
  onHide() { this._epoch++; this.setData({ profile: null, loading: false, busy: false, error: '' }); },
  onUnload() { this.onHide(); },
  async load() {
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({ profile: null, error: '', loading: !!startedToken });
    if (!startedToken) return;
    try {
      const profile = await request<Profile>('/auth/me');
      if (epoch === this._epoch && token() === startedToken) this.setData({ profile });
    } catch (error) {
      if (epoch === this._epoch && token() === startedToken) this.setData({ error: message(error) });
    } finally {
      if (epoch === this._epoch) this.setData({ loading: false });
    }
  },
  personal() { wx.navigateTo({ url: '/pages/account-profile/index' }); },
  phone() {
    if (this.data.busy) return;
    wx.navigateTo({
      url: '/pages/account-phone/index',
      fail: () => this.setData({ error: '手机号页面暂未打开，请重试' }),
    });
  },
  agreements() { wx.navigateTo({ url: '/pages/agreements/index' }); },
  login() { openLogin(); },
  async exit() {
    if (this.data.busy) return;
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({ busy: true, error: '' });
    try {
      const confirmed = await new Promise<boolean>(resolve => {
        wx.showModal({
          title: '退出登录',
          content: '确定退出当前账号吗？',
          confirmText: '退出登录',
          cancelText: '取消',
          success: result => resolve(result.confirm),
          fail: () => resolve(false),
        });
      });
      if (!confirmed || epoch !== this._epoch || token() !== startedToken) return;
      await logout();
      if (epoch === this._epoch && (!token() || token() === startedToken)) {
        this.setData({ profile: null });
        wx.switchTab({ url: '/pages/profile/index' });
      }
    } catch (error) {
      if (epoch !== this._epoch || (token() && token() !== startedToken)) return;
      if (error instanceof ApiError && error.status === 401) this.setData({ profile: null });
      else this.setData({ error: message(error) });
    } finally {
      if (epoch === this._epoch) this.setData({ busy: false });
    }
  },
});
