import { type Profile, ApiError, clearSession, localPreview, logout, message, openLogin, request, token } from '../../utils/session';
import { avatarDataUrl } from '../../utils/account-avatar';
Page({
  _epoch: 0,
  _navigating: false,
  data: {
    bindDriver: false, inviteCode: '', inviteReady: false, driverBusy: false,
    canBindDriver: false, hasDriverRole: false, driverMessage: '',
    commonServices: [
      {
        "key": "travellers",
        "title": "常用乘车人",
        "icon": "person"
      },
      {
        "key": "customer-contact",
        "title": "联系客服",
        "icon": "contact"
      }
    ],
    customerServices: [
      {
        "key": "merchant-join",
        "title": "商家入驻",
        "icon": "shop"
      },
      {
        "key": "coupon-center",
        "title": "优惠中心",
        "icon": "ticket"
      },
      {
        "key": "shipping-address",
        "title": "收货地址",
        "icon": "pin"
      },
      {
        "key": "feedback",
        "title": "问题反馈",
        "icon": "help"
      },
      {
        "key": "business-cooperation",
        "title": "商务合作",
        "icon": "heart"
      },
      {
        "key": "about",
        "title": "关于我们",
        "icon": "info"
      }
    ],
    loading: false, busy: false, error: '', profile: null as Profile | null, local: localPreview(),
    editing: false, avatarBusy: false, saving: false, nickname: '', draftAvatar: '',
    avatarChanged: false, nicknameError: '', avatarError: '', saveError: '', saved: false, needsRefresh: false,
    ownerVisible: false, ownerRequest: '', ownerNonce: '', ownerMessage: '', ownerBusy: false,
  },
  onShow() { this._navigating = false; void this.load(); },
  onHide() {
    this._epoch++;
    this.setData({
      bindDriver: false, inviteCode: '', inviteReady: false, canBindDriver: false, hasDriverRole: false, driverBusy: false, driverMessage: '',
      profile: null, loading: false, busy: false, error: '', editing: false,
      avatarBusy: false, saving: false, nickname: '', draftAvatar: '', avatarChanged: false,
      nicknameError: '', avatarError: '', saveError: '', saved: false, needsRefresh: false,
      ownerVisible: false, ownerRequest: '', ownerNonce: '', ownerMessage: '', ownerBusy: false,
    });
  },
  onUnload() { this.onHide(); },
  async load() {
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({
      error: '', profile: null, loading: false, editing: false, saved: false,
      nickname: '', draftAvatar: '', saving: false, avatarBusy: false, needsRefresh: false,
      ownerVisible: false, ownerRequest: '', ownerNonce: '', ownerMessage: '', ownerBusy: false,
    });
    if (!startedToken) return;
    this.setData({ loading: true });
    try {
      const profile = await request<Profile>('/auth/me');
      if (epoch === this._epoch && startedToken === token()) {
        const hasDriverRole = !!profile.roles?.some(item => item.role === 'DRIVER');
        const roles = profile.roles?.map(item => item.role) || [];
        const eligibleRoles = roles.includes('USER')
          && (roles.length === 1 || (roles.length === 2 && roles.includes('ADMIN')));
        this.setData({
          profile, hasDriverRole,
          canBindDriver: !profile.demo && ['USER', 'ADMIN'].includes(profile.role) && eligibleRoles,
        });
      }
    } catch (error) {
      if (epoch === this._epoch && startedToken === token()
        && !(error instanceof ApiError && error.status === 401)) this.setData({ error: message(error) });
    } finally { if (epoch === this._epoch) this.setData({ loading: false }); }
  },
  showDriverInvite() {
    if (!this.data.driverBusy) this.setData({ bindDriver: !this.data.bindDriver, inviteCode: '', inviteReady: false, driverMessage: '' });
  },
  editInvite(event: WechatMiniprogram.Input) {
    const inviteCode = event.detail.value.trim().toUpperCase();
    this.setData({ inviteCode, inviteReady: /^[A-F0-9]{24}$/.test(inviteCode), driverMessage: '' });
  },
  async verifyDriverPhone(event: { detail: { code?: string } }) {
    if (!this.data.canBindDriver || this.data.driverBusy || !this.data.inviteReady) return;
    if (!event.detail.code) {
      this.setData({ driverMessage: '请授权微信验证手机号' });
      return;
    }
    const epoch = this._epoch;
    const account = token();
    this.setData({ driverBusy: true, driverMessage: '' });
    try {
      const binding = await request<{ carrierName: string }>('/driver-invitations/claim', 'POST', {
        inviteCode: this.data.inviteCode,
        phoneCode: event.detail.code,
      });
      if (epoch !== this._epoch || account !== token()) return;
      this.setData({
        bindDriver: false, inviteCode: '', inviteReady: false, driverBusy: false,
        driverMessage: '已绑定车队 · ' + binding.carrierName,
      });
      await this.load();
    } catch (error) {
      if (epoch === this._epoch && account === token()) this.setData({ driverMessage: message(error) });
    } finally {
      if (epoch === this._epoch && account === token()) this.setData({ driverBusy: false });
    }
  },
  async enterDriver() {
    if (!this.data.hasDriverRole || this.data.driverBusy) return;
    const epoch = this._epoch;
    const account = token();
    this.setData({ driverBusy: true, driverMessage: '' });
    try {
      if (this.data.profile?.role !== 'DRIVER') await request('/auth/switch-role', 'POST', { role: 'DRIVER' });
      if (epoch === this._epoch && account === token()) this.workbench();
    } catch (error) {
      if (epoch === this._epoch && account === token()) this.setData({ driverMessage: message(error) });
    } finally {
      if (epoch === this._epoch && account === token()) this.setData({ driverBusy: false });
    }
  },
  login() { openLogin(); },
  settings() { this.openCustomerPage('account-settings'); },
  personal() { this.openCustomerPage('account-profile'); },
  openService(event: WechatMiniprogram.BaseEvent) {
    const key = String(event.currentTarget.dataset.key || '');
    if (![...this.data.commonServices, ...this.data.customerServices].some(item => item.key === key)) return;
    this.openCustomerPage(key);
  },
  openCustomerPage(key: string) {
    const routes: Record<string, string> = {
      'account-settings': '/pages/account-settings/index',
      'account-profile': '/pages/account-profile/index',
      travellers: '/pages/travellers/index',
      'customer-contact': '/pages/customer-contact/index',
      'merchant-join': '/pages/merchant-join/index',
      'coupon-center': '/pages/coupon-center/index',
      'shipping-address': '/pages/shipping-address/index',
      feedback: '/pages/feedback/index',
      'business-cooperation': '/pages/business-cooperation/index',
      about: '/pages/about/index',
    };
    if (!routes[key] || this._navigating) return;
    this._navigating = true;
    wx.navigateTo({
      url: routes[key],
      fail: () => { wx.showToast({ title: '打开失败，请重试', icon: 'none' }); },
      complete: () => { this._navigating = false; },
    });
  },
  toggleOwner() {
    if (this.data.ownerBusy) return;
    this.setData({ ownerVisible: !this.data.ownerVisible, ownerRequest: '', ownerNonce: '', ownerMessage: '' });
  },
  ownerRequestInput(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ ownerRequest: event.detail.value.trim() });
  },
  ownerNonceInput(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ ownerNonce: event.detail.value.trim() });
  },
  async confirmOwner() {
    if (this.data.ownerBusy || !this.data.ownerVisible || this.data.profile?.role !== 'USER' || this.data.profile.demo) return;
    const requestId = this.data.ownerRequest;
    const proofNonce = this.data.ownerNonce;
    if (!/^[a-f0-9-]{36}$/i.test(requestId) || !/^[A-Za-z0-9_-]{43}$/.test(proofNonce)) {
      this.setData({ ownerMessage: '请填写完整的申请编号和本人确认凭证。' });
      return;
    }
    const epoch = this._epoch;
    const startedToken = token();
    this.setData({ ownerBusy: true, ownerMessage: '' });
    try {
      const choice = await wx.showModal({ title: '确认本人操作', content: '仅在本人申请员工激活、密码恢复或微信关联时确认。' });
      if (!choice.confirm || epoch !== this._epoch || startedToken !== token()) return;
      await request('/admin-auth/recovery/owner-confirm', 'POST', { requestId, proofNonce });
      if (epoch === this._epoch && startedToken === token()) {
        this.setData({ ownerMessage: '本人确认已完成，请按本人渠道提示继续设置密码或由管理员完成关联。' });
      }
    } catch (error) {
      if (epoch === this._epoch && startedToken === token()) this.setData({ ownerMessage: message(error) });
    } finally {
      if (epoch === this._epoch) this.setData({ ownerBusy: false, ownerNonce: '' });
    }
  },
  editProfile() {
    const profile = this.data.profile;
    if (!profile || this.data.busy || this.data.saving || this.data.avatarBusy) return;
    this.setData({
      editing: true, nickname: profile.nickname || '', draftAvatar: profile.avatarUrl || '',
      avatarChanged: false, nicknameError: '', avatarError: '', saveError: '', saved: false, needsRefresh: false,
    });
  },
  cancelEdit() {
    if (this.data.saving || this.data.avatarBusy) return;
    this.setData({ editing: false, nickname: '', draftAvatar: '', saveError: '', nicknameError: '', avatarError: '' });
  },
  nicknameInput(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    this.setData({ nickname: event.detail.value, nicknameError: '', saved: false });
  },
  nicknameReview(event: WechatMiniprogram.CustomEvent<{ pass: boolean }>) {
    if (!event.detail.pass) this.setData({ nickname: '', nicknameError: '昵称未通过检测，请重新填写' });
  },
  async chooseAvatar(event: WechatMiniprogram.CustomEvent<{ avatarUrl?: string }>) {
    const filePath = event.detail.avatarUrl;
    if (!filePath || !this.data.editing || this.data.avatarBusy || this.data.saving) return;
    const epoch = this._epoch;
    const startedToken = token();
    this.setData({ avatarBusy: true, avatarError: '', saved: false });
    try {
      const draftAvatar = await avatarDataUrl(filePath, this);
      if (epoch !== this._epoch || token() !== startedToken) return;
      this.setData({ draftAvatar, avatarChanged: true });
    } catch (error) {
      if (epoch === this._epoch && token() === startedToken) this.setData({ avatarError: message(error) });
    } finally {
      if (epoch === this._epoch && token() === startedToken) this.setData({ avatarBusy: false });
    }
  },
  async saveProfile(event: WechatMiniprogram.CustomEvent<{ value: { nickname?: string } }>) {
    if (!this.data.profile || !this.data.editing || this.data.saving || this.data.avatarBusy || this.data.needsRefresh) return;
    const nickname = (event.detail.value.nickname || '').trim();
    if (!nickname || [...nickname].length > 32 || /[\u0000-\u001f\u007f-\u009f]/u.test(nickname)) {
      this.setData({ nicknameError: '请输入1至32字昵称' });
      return;
    }
    const epoch = this._epoch;
    const startedToken = token();
    if (!startedToken) return;
    this.setData({ saving: true, saveError: '', nicknameError: '' });
    try {
      const profile = await request<Profile>('/auth/profile', 'POST', {
        nickname, version: this.data.profile.profileVersion || 0,
        ...(this.data.avatarChanged ? { avatarUrl: this.data.draftAvatar } : {}),
      });
      if (epoch !== this._epoch || token() !== startedToken) return;
      this.setData({ profile, editing: false, nickname: '', draftAvatar: '', saved: true });
    } catch (error) {
      if (epoch === this._epoch && !token() && error instanceof ApiError && error.status === 401) {
        this.onHide();
        return;
      }
      if (epoch !== this._epoch || token() !== startedToken) return;
      this.setData({
        saveError: message(error),
        needsRefresh: error instanceof ApiError && (error.status === 409 || error.status === 0),
      });
    } finally {
      if (epoch === this._epoch) this.setData({ saving: false });
    }
  },
  copyAccountId() {
    const id = this.data.profile?.id;
    if (!id) return;
    wx.setClipboardData({ data: id, fail: () => this.setData({ error: '复制失败，请重试' }) });
  },
  workbench() { wx.navigateTo({ url: '/pages/workbench/index' }); },
  travellers() { wx.navigateTo({ url: '/pages/travellers/index' }); },
  operations() { wx.navigateTo({url:'/pages/operations/index'}); },
  async exit() {
    if (this.data.busy || this.data.saving || this.data.avatarBusy) return;
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({ busy: true, error: '' });
    try {
      await logout();
      if (epoch === this._epoch && (!token() || token() === startedToken)) this.onHide();
    }
    catch (error) {
      if (epoch !== this._epoch || (token() && token() !== startedToken)) return;
      if (error instanceof ApiError && error.status === 401) this.onHide();
      else this.setData({ error: message(error) });
    }
    finally { this.setData({ busy: false }); }
  },
  forget() {
    this.onHide();
    clearSession(true);
  },
  async change(event: WechatMiniprogram.BaseEvent) {
    if (this.data.busy || this.data.saving || this.data.avatarBusy) return;
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({ busy: true, error: '' });
    try {
      await request('/auth/switch-role', 'POST', { role: event.currentTarget.dataset.role });
      if (epoch === this._epoch && startedToken === token()) await this.load();
    }
    catch (error) {
      if (epoch === this._epoch && startedToken === token()) this.setData({ error: message(error) });
    }
    finally { this.setData({ busy: false }); }
  },
});
