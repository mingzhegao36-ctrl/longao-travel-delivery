import { ApiError, message, onSessionChange, request, token } from '../../utils/session';
import { documentLabel, documentOptions, passportFieldErrors, type Traveller } from '../../utils/travellers';
import { canVerify, identityLabel, type IdentityStatus } from '../../utils/identity-verification';
import { newRequestKey, withBookingKey } from '../../utils/bus-orders';

const blankForm = {
  id: '', version: 0, name: '', documentType: 'CN_ID', documentNumber: '', birthDate: '', isSelf: false,
  passportIssuingCountry: '', passportExpiryDate: '',
};

Page({
  _epoch: 0,
  _unsubscribe: null as (() => void) | null,
  _verificationKeys: {} as Record<string, string>,
  _verificationRun: 0,
  data: {
    loading: true, busy: false, error: '', formError: '', needsLogin: false,
    travellers: [] as (Traveller & {
      documentLabel: string; displayName?: string; identityState?: string; identityLabel?: string; canVerify?: boolean;
      passportExpired?: boolean;
    })[], hasSelf: false,
    verificationBusy: false, verificationError: '', verificationEnabled: false,
    editing: false, form: { ...blankForm }, typeIndex: 0, documentOptions,
    numberHint: '', today: '', dataMode: '',
    passportErrors: { country: '', expiry: '' },
  },
  _bookingKey: '',
  onLoad(options: Record<string, string | undefined> = {}) {
    this._bookingKey = options.bookingKey || '';
    this._unsubscribe = onSessionChange(() => this.onHide());
  },
  onShow() { void this.load(); },
  onHide() {
    this._epoch++;
    this._verificationRun++;
    this._verificationKeys = {};
    this.setData({ travellers: [], busy: false, editing: false, form: { ...blankForm }, verificationBusy: false,
      loading: false, hasSelf: false, needsLogin: !token(), error: '', formError: '', verificationError: '',
      verificationEnabled: false });
  },
  onUnload() {
    this._unsubscribe?.();
    this._unsubscribe = null;
    this.onHide();
  },
  async load(silent: boolean | WechatMiniprogram.BaseEvent = false) {
    // Existing WXML binds refresh/retry directly to load; event calls refresh silently.
    const fromButton = typeof silent === 'object';
    if (fromButton && (this.data.loading || this.data.busy || this.data.verificationBusy)) return;
    const epoch = ++this._epoch, startedToken = token();
    const keepList = (silent === true || fromButton) && this.data.travellers.length > 0;
    this.setData({ error: '', needsLogin: !startedToken });
    if (!startedToken) {
      this.setData({ loading: false, busy: false, travellers: [], hasSelf: false });
      return;
    }
    if (keepList) {
      this.setData({ busy: true });
    } else {
      this.setData({ loading: true, travellers: [], hasSelf: false });
    }
    try {
      const result = await request<{
        travellers: Traveller[]; dataMode?: string; verificationRequired?: boolean;
      }>('/travellers');
      if (epoch !== this._epoch || token() !== startedToken) return;
      const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
      this.setData({
        verificationEnabled: result.verificationRequired === true,
        travellers: result.travellers.map(person => ({
          ...person, documentLabel: documentLabel(person.documentType),
          displayName: result.dataMode === 'local-persisted-demo'
            ? person.name.replace(/^本机联调虚构/, '') : person.name,
          identityLabel: person.documentType === 'PASSPORT' ? '护照暂未联网核验'
            : person.identityState ? identityLabel(person.identityState, person.documentType) : '',
          canVerify: result.verificationRequired === true && person.documentType === 'CN_ID'
            && canVerify(person.identityState || 'UNVERIFIED'),
          passportExpired: person.documentType === 'PASSPORT'
            && !!person.passportExpiryDate && person.passportExpiryDate < today,
        })),
        hasSelf: result.travellers.some(person => person.isSelf),
        dataMode: result.dataMode || '',
        today,
      });
      if (result.dataMode === 'mysql-travellers') await this.loadVerification(epoch, startedToken);
    } catch (error) {
      if (epoch === this._epoch && !token()) {
        this.setData({ needsLogin: true, travellers: [], hasSelf: false });
      }
      else if (epoch === this._epoch && token() === startedToken) this.setData({ error: message(error), needsLogin: error instanceof ApiError && error.status === 401 });
    } finally {
      if (epoch === this._epoch && (token() === startedToken || !token())) {
        this.setData({ loading: false, busy: false });
      }
    }
  },
  async loadVerification(epoch: number, startedToken: string) {
    this.setData({ verificationError: '' });
    try {
      const result = await request<{ statuses: IdentityStatus[]; enabled: boolean }>('/identity-verifications');
      if (epoch !== this._epoch || token() !== startedToken) return;
      this.setData({
        verificationEnabled: result.enabled,
        travellers: this.data.travellers.map(person => {
          const status = result.statuses.find(item => item.id === person.id && item.version === person.version);
          const state = status?.state || 'UNAVAILABLE';
          return { ...person, identityState: state, identityLabel: identityLabel(state, person.documentType),
            canVerify: result.enabled && person.documentType === 'CN_ID' && canVerify(state) };
        }),
      });
    } catch (error) {
      if (epoch === this._epoch && token() === startedToken) {
        // Keep the trusted /travellers snapshot and its verification entry on a status-query failure.
        this.setData({ verificationError: message(error) });
      }
    }
  },
  async verifyIdentity(event: WechatMiniprogram.BaseEvent) {
    if (this.data.busy || this.data.verificationBusy || this.data.loading) return;
    const person = this.data.travellers.find(item => item.id === event.currentTarget.dataset.id);
    if (!person?.canVerify) return;
    const epoch = this._epoch, startedToken = token();
    const run = ++this._verificationRun;
    this.setData({ verificationBusy: true, verificationError: '' });
    try {
      const retryUnknown = person.identityState === 'UNKNOWN';
      const confirmation = await wx.showModal({
        title: retryUnknown ? '确认重新核验' : '乘车人身份核验',
        content: '将姓名与身份证号提供给腾讯云核对，用于购票资料核验。请确认已取得乘车人授权。'
          + (retryUnknown ? '上次结果未明，请先刷新状态。重新核验会再次提交身份信息。' : ''),
        confirmText: '同意核验',
      });
      if (!confirmation.confirm || epoch !== this._epoch || token() !== startedToken) return;
      const slot = `${person.id}:${person.version}`;
      if (retryUnknown) delete this._verificationKeys[slot];
      this._verificationKeys[slot] ||= newRequestKey();
      await request(`/identity-verifications/${encodeURIComponent(person.id)}`, 'POST', {
        requestKey: this._verificationKeys[slot], version: person.version,
        consent: 'IDENTITY_V1', retryUnknown,
        ...(this._bookingKey ? { bookingKey: this._bookingKey } : {}),
      });
      if (epoch !== this._epoch || token() !== startedToken) return;
      delete this._verificationKeys[slot];
      await this.load();
    } catch (error) {
      if (epoch === this._epoch && token() === startedToken) {
        this.setData({ verificationError: `${message(error)}；请先刷新核验状态，勿连续提交。` });
      }
    } finally {
      if (run === this._verificationRun && token() === startedToken) {
        this.setData({ verificationBusy: false });
      }
    }
  },
  async removeTraveller(event: WechatMiniprogram.BaseEvent) {
    if (this.data.loading || this.data.busy || this.data.verificationBusy) return;
    const person = this.data.travellers.find(item => item.id === event.currentTarget.dataset.id);
    const startedToken = token();
    if (!person?.editable || !startedToken) return;
    const epoch = this._epoch;
    this.setData({ busy: true });
    try {
      const decision = await wx.showModal({
        title: '删除乘车人',
        content: `确定删除「${person.displayName || person.name}」吗？`,
        confirmText: '删除',
      });
      if (!decision.confirm || this._epoch !== epoch || token() !== startedToken) return;
      await request(`/travellers/${encodeURIComponent(person.id)}/remove`, 'POST', { version: person.version });
      if (this._epoch !== epoch || token() !== startedToken) return;
      const travellers = this.data.travellers.filter(item => item.id !== person.id);
      this.setData({ travellers, hasSelf: travellers.some(item => item.isSelf) });
      wx.showToast({ title: '已删除', icon: 'success' });
    } catch (error) {
      if (this._epoch !== epoch || (token() && token() !== startedToken)) return;
      wx.showToast({ title: message(error), icon: 'none' });
    } finally {
      if (this._epoch === epoch) this.setData({ busy: false });
    }
    await this.load(true);
  },
  openAdd() {
    if (this.data.busy || this.data.verificationBusy || this.data.loading) return;
    wx.navigateTo({ url: withBookingKey('/pages/traveller-edit/index', this._bookingKey) });
  },
  openEdit(event: WechatMiniprogram.BaseEvent) {
    if (this.data.busy || this.data.verificationBusy || this.data.loading) return;
    const person = this.data.travellers.find(item => item.id === event.currentTarget.dataset.id);
    if (!person?.editable) return;
    wx.navigateTo({ url: withBookingKey('/pages/traveller-edit/index?id=' + encodeURIComponent(person.id), this._bookingKey) });
  },
  login() { wx.navigateTo({ url: '/pages/login/index?returnTo=travellers' }); },
  add(event: WechatMiniprogram.BaseEvent) {
    if (this.data.busy || this.data.verificationBusy) return;
    this.setData({
      editing: true, formError: '', typeIndex: 0, numberHint: '', passportErrors: { country: '', expiry: '' },
      form: { ...blankForm, isSelf: event.currentTarget.dataset.self === 'yes' },
    });
  },
  edit(event: WechatMiniprogram.BaseEvent) {
    if (this.data.busy || this.data.verificationBusy) return;
    const person = this.data.travellers.find(item => item.id === event.currentTarget.dataset.id);
    if (!person?.editable) return;
    this.setData({
      editing: true, formError: '', typeIndex: documentOptions.findIndex(option => option.key === person.documentType),
      numberHint: `原证件 ${person.documentNumberMasked}，留空保留`,
      passportErrors: { country: '', expiry: '' },
      form: {
        id: person.id, version: person.version, name: person.name, documentType: person.documentType,
        documentNumber: '', birthDate: person.birthDate, isSelf: person.isSelf,
        passportIssuingCountry: person.passportIssuingCountry || '', passportExpiryDate: person.passportExpiryDate || '',
      },
    });
  },
  field(event: WechatMiniprogram.Input) {
    if (this.data.busy) return;
    const field = String(event.currentTarget.dataset.field);
    if (field === 'name' || field === 'documentNumber' || field === 'passportIssuingCountry') {
      this.setData({ [`form.${field}`]: event.detail.value, passportErrors: { country: '', expiry: '' } });
    }
  },
  changeType(event: WechatMiniprogram.PickerChange) {
    if (this.data.busy) return;
    const index = Number(event.detail.value), option = documentOptions[index];
    if (!option || index === this.data.typeIndex) return;
    this.setData({
      typeIndex: index, 'form.documentType': option.key, 'form.documentNumber': '', 'form.birthDate': '', numberHint: '',
      'form.passportIssuingCountry': '', 'form.passportExpiryDate': '', passportErrors: { country: '', expiry: '' },
    });
  },
  changeBirth(event: WechatMiniprogram.PickerChange) {
    if (!this.data.busy) this.setData({ 'form.birthDate': String(event.detail.value) });
  },
  changeExpiry(event: WechatMiniprogram.PickerChange) {
    if (!this.data.busy) {
      this.setData({ 'form.passportExpiryDate': String(event.detail.value), 'passportErrors.expiry': '' });
    }
  },
  clearExpiry() {
    if (!this.data.busy) this.setData({ 'form.passportExpiryDate': '', 'passportErrors.expiry': '' });
  },
  cancel() { if (!this.data.busy) this.setData({ editing: false, form: { ...blankForm }, formError: '' }); },
  async save() {
    if (this.data.busy) return;
    const { form } = this.data;
    if (!form.name.trim() || (!form.documentNumber.trim() && !this.data.numberHint)
      || (form.documentType !== 'CN_ID' && !form.birthDate)) {
      this.setData({ formError: '请填写姓名、证件号码和所需出生日期' }); return;
    }
    const passportErrors = passportFieldErrors(form);
    this.setData({ passportErrors });
    if (passportErrors.country || passportErrors.expiry) return;
    const startedToken = token(), epoch = this._epoch;
    this.setData({ busy: true, formError: '' });
    try {
      await request(`/travellers${form.id ? `/${encodeURIComponent(form.id)}` : ''}`, 'POST', { ...form, documentNumber: form.documentNumber.trim() });
      if (epoch !== this._epoch || token() !== startedToken) return;
      this.setData({ editing: false, form: { ...blankForm } });
      await this.load();
      wx.showToast({ title: '资料已保存', icon: 'success' });
    } catch (error) {
      if (epoch === this._epoch && token() === startedToken) this.setData({ formError: message(error) });
    } finally { this.setData({ busy: false }); }
  },
});
