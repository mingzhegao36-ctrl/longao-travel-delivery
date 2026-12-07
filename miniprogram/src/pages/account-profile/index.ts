import { type Profile, ApiError, clearSession, localPreview, message, openLogin, onSessionChange, request, token } from '../../utils/session';
import { avatarDataUrl } from '../../utils/account-avatar';
Page({
  _epoch: 0,
  _loadedToken: '',
  _unsubscribe: null as (() => void) | null,
  data: {
    loading: false, busy: false, error: '', profile: null as Profile | null, local: localPreview(),
    visibleRoles: [] as Profile['roles'],
    editing: false, avatarBusy: false, saving: false, nickname: '', draftAvatar: '',
    avatarChanged: false, nicknameError: '', avatarError: '', saveError: '', saved: false, needsRefresh: false,
  },
  onLoad() {
    this._unsubscribe = onSessionChange(() => this.resetState());
  },
  onShow() {
    if (this.data.editing && this.data.profile && token() === this._loadedToken) return;
    void this.load();
  },
  onHide() {
    if (this.data.editing && this.data.profile && token() === this._loadedToken) return;
    this.resetState();
  },
  resetState() {
    this._loadedToken = '';
    this._epoch++;
    this.setData({
      profile: null, visibleRoles: [], loading: false, busy: false, error: '', editing: false,
      avatarBusy: false, saving: false, nickname: '', draftAvatar: '', avatarChanged: false,
      nicknameError: '', avatarError: '', saveError: '', saved: false, needsRefresh: false,
    });
  },
  onUnload() {
    this._unsubscribe?.();
    this._unsubscribe = null;
    this.resetState();
  },
  async load() {
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({
      error: '', profile: null, visibleRoles: [], loading: false, editing: false, saved: false,
      nickname: '', draftAvatar: '', saving: false, avatarBusy: false, needsRefresh: false,
    });
    if (!startedToken) return;
    this.setData({ loading: true });
    try {
      const profile = await request<Profile>('/auth/me');
      if (epoch === this._epoch && startedToken === token()) {
        this._loadedToken = startedToken;
        this.setData({
          profile,
          visibleRoles: (profile.roles || []).filter(item => item.role !== 'ADMIN'),
        });
      }
    } catch (error) {
      if (epoch === this._epoch && startedToken === token()
        && !(error instanceof ApiError && error.status === 401)) this.setData({ error: message(error) });
    } finally { if (epoch === this._epoch) this.setData({ loading: false }); }
  },
  login() { openLogin(); },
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
    const nickname = (event?.detail?.value?.nickname || this.data.nickname || '').trim();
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
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch (error) {
      if (epoch === this._epoch && !token() && error instanceof ApiError && error.status === 401) {
        this.resetState();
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
  forget() {
    this.resetState();
    clearSession(true);
  },
  async change(event: WechatMiniprogram.BaseEvent) {
    if (this.data.busy || this.data.saving || this.data.avatarBusy) return;
    const role = event.currentTarget.dataset.role;
    if (!this.data.visibleRoles.some(item => item.role === role) || role === this.data.profile?.role) return;
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({ busy: true, error: '' });
    try {
      await request('/auth/switch-role', 'POST', { role });
      if (epoch === this._epoch && startedToken === token()) await this.load();
    }
    catch (error) {
      if (epoch === this._epoch && startedToken === token()) this.setData({ error: message(error) });
    }
    finally { this.setData({ busy: false }); }
  },
});

