import { type Profile, message, onSessionChange, request, token } from '../../utils/session';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const nonce = /^[A-Za-z0-9_-]{43}$/;

Page({
  _epoch: 0,
  _sessionToken: '',
  _unsubscribe: null as (() => void) | null,
  data: {
    requestId: '', proofNonce: '', ownerMessage: '', ownerBusy: false,
    profile: null as Profile | null, loading: false, error: '',
  },
  onLoad(options: Record<string, string | undefined>) {
    this._sessionToken = token();
    const requestId = options.requestId || '';
    if (uuid.test(requestId)) {
      this.setData({ requestId });
      return;
    }
    try {
      const scene = decodeURIComponent(options.scene || '');
      if (/^[a-f0-9]{32}$/i.test(scene)) {
        const id = scene.toLowerCase().replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
        this.setData({ requestId: id });
      }
    } catch {
      // Malformed percent encoding is not a confirmation request.
    }
  },
  onShow() {
    this._unsubscribe?.();
    this._unsubscribe = onSessionChange(() => this.clearPrivate());
    void this.load();
  },
  clearPrivate() {
    this._epoch++;
    this._sessionToken = token();
    this.setData({
      requestId: '', proofNonce: '', ownerMessage: '', profile: null,
      ownerBusy: false, loading: false, error: '',
    });
  },
  onHide() {
    this._unsubscribe?.();
    this._unsubscribe = null;
    this.clearPrivate();
  },
  onUnload() { this.onHide(); },
  current(epoch: number, startedToken: string) {
    if (this._sessionToken !== token()) this.clearPrivate();
    return epoch === this._epoch && startedToken === token();
  },
  async load() {
    if (this._sessionToken !== token()) this.clearPrivate();
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({ profile: null, error: '', loading: !!startedToken });
    if (!startedToken) return;
    try {
      const profile = await request<Profile>('/auth/me');
      if (this.current(epoch, startedToken)) this.setData({ profile });
    } catch (error) {
      if (this.current(epoch, startedToken)) this.setData({ error: message(error) });
    } finally {
      if (this.current(epoch, startedToken)) this.setData({ loading: false });
    }
  },
  login() {
    this.clearPrivate();
    wx.navigateTo({ url: '/pages/login/index?returnTo=staff-confirm' });
  },
  requestInput(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    if (!this.current(this._epoch, this._sessionToken) || this.data.ownerBusy) return;
    this.setData({ requestId: event.detail.value.trim(), ownerMessage: '' });
  },
  nonceInput(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    if (!this.current(this._epoch, this._sessionToken) || this.data.ownerBusy) return;
    this.setData({ proofNonce: event.detail.value.trim(), ownerMessage: '' });
  },
  async confirmOwner() {
    if (!this.current(this._epoch, this._sessionToken) || !token() || this.data.ownerBusy
      || this.data.profile?.role !== 'USER' || this.data.profile.demo) return;
    const { requestId, proofNonce } = this.data;
    if (!uuid.test(requestId) || !nonce.test(proofNonce)) {
      this.setData({ ownerMessage: '请填写完整的申请编号和本人确认凭证' });
      return;
    }
    const epoch = this._epoch;
    const startedToken = token();
    this.setData({ ownerBusy: true, ownerMessage: '' });
    try {
      const choice = await wx.showModal({
        title: '确认本人操作', content: '仅在本人申请员工激活、密码恢复或微信关联时确认。',
      });
      if (!this.current(epoch, startedToken) || !choice.confirm) return;
      await request('/admin-auth/recovery/owner-confirm', 'POST', { requestId, proofNonce });
      if (this.current(epoch, startedToken)) {
        this.setData({ ownerMessage: '本人确认已完成，请按本人渠道提示继续设置密码或由管理员完成关联。' });
      }
    } catch (error) {
      if (this.current(epoch, startedToken)) this.setData({ ownerMessage: message(error) });
    } finally {
      if (this.current(epoch, startedToken)) this.setData({ ownerBusy: false, proofNonce: '' });
    }
  },
});
