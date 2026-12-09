import type { PhoneEvent } from '../../utils/phone-fill';
import { ApiError, message, onSessionChange, request, token } from '../../utils/session';
import { identitySaveNeedsConsent, identityFormPreview, identityAgeHint, documentLabel, documentOptions, passportFieldErrors, type Traveller } from '../../utils/travellers';
import { canVerify, identityLabel, type IdentityStatus } from '../../utils/identity-verification';
import { newRequestKey } from '../../utils/bus-orders';

const blankForm = {
  id: '', version: 0, name: '', documentType: 'CN_ID', documentNumber: '', birthDate: '', isSelf: false,
  passportIssuingCountry: '', passportExpiryDate: '',
  phone: '', gender: 'M', isDefaultContact: false,
};

Page({
  fillPhone(event: PhoneEvent) {
    if (this.data.busy || !this.data.editing || !/^1[3-9]\d{9}$/.test(event.detail.phone || '')) return;
    this.setData({ 'form.phone': event.detail.phone! });
  },
  _epoch: 0,
  _unsubscribe: null as (() => void) | null,
  _targetId: '',
  _isSelf: false,
  _bookingKey: '',
  _genderChosen: false,
  _saveKey: '',
  _saveFingerprint: '',
  _saveRetryUnknown: false,
  _verificationKeys: {} as Record<string, string>,
  _verificationRun: 0,
  data: {
    loading: true, busy: false, error: '', formError: '', needsLogin: false,
    travellers: [] as (Traveller & {
      documentLabel: string; identityState?: string; identityLabel?: string; canVerify?: boolean;
      passportExpired?: boolean;
    })[], hasSelf: false,
    verificationBusy: false, verificationError: '', verificationEnabled: false, identityStatusText: '',
    editing: false, form: { ...blankForm }, typeIndex: 0, documentOptions,
    numberHint: '', today: '', dataMode: '', identityError: '', identityHint: '', verificationRequired: false,
    passportErrors: { country: '', expiry: '' },
    genderOptions: [
      { value: 'M', label: '男' },
      { value: 'F', label: '女' },
    ],
  },
  onLoad(options: Record<string, string | undefined>) {
    this._unsubscribe = onSessionChange(() => this.onHide());
    this._bookingKey = options.bookingKey || '';
    this._targetId = options.id || '';
    this._isSelf = options.self === 'yes';
    wx.setNavigationBarTitle({ title: this._targetId ? '编辑乘客' : this._isSelf ? '绑定本人资料' : '添加乘客' });
  },
  onShow() { void this.initialize(); },
  async initialize() {
    const epoch = this._epoch + 1;
    const startedToken = token();
    await this.load();
    if (epoch !== this._epoch || token() !== startedToken) return;
    if (this.data.loading || this.data.error || this.data.needsLogin) return;
    if (this._targetId) {
      const person = this.data.travellers.find(item => item.id === this._targetId);
      if (!person || !person.editable) {
        this.setData({ error: person ? '有未完成订单，暂不可修改' : '乘客不存在，请返回重选' });
        return;
      }
      this.startEdit(person.id);
    } else {
      if (this._isSelf && this.data.hasSelf) {
        this.setData({ error: '已添加本人，请返回查看' });
        return;
      }
      this.startAdd(this._isSelf);
    }
  },
  onHide() {
    this._epoch++;
    this._verificationRun++;
    this._verificationKeys = {};
    this._saveKey = '';
    this._saveFingerprint = '';
    this._saveRetryUnknown = false;
    this.setData({ travellers: [], editing: false, busy: false, form: { ...blankForm }, verificationBusy: false,
      loading: false, hasSelf: false, needsLogin: !token(), error: '', formError: '',
      identityHint: '', identityError: '', verificationError: '', identityStatusText: '',
      verificationRequired: false, verificationEnabled: false });
  },
  onUnload() {
    this._unsubscribe?.();
    this._unsubscribe = null;
    this.onHide();
  },
  async load() {
    const epoch = ++this._epoch, startedToken = token();
    this.setData({ loading: true, error: '', needsLogin: !startedToken, travellers: [], hasSelf: false });
    if (!startedToken) { this.setData({ loading: false }); return; }
    try {
      const result = await request<{ travellers: Traveller[]; dataMode?: string; verificationRequired?: boolean }>('/travellers');
      if (epoch !== this._epoch || token() !== startedToken) return;
      const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
      this.setData({
        travellers: result.travellers.map(person => ({
          ...person, documentLabel: documentLabel(person.documentType),
          identityLabel: identityLabel(person.identityState || 'UNVERIFIED', person.documentType),
          passportExpired: person.documentType === 'PASSPORT'
            && !!person.passportExpiryDate && person.passportExpiryDate < today,
        })),
        hasSelf: result.travellers.some(person => person.isSelf),
        dataMode: result.dataMode || '',
        verificationRequired: result.verificationRequired === true,
        today,
      });
      if (result.dataMode === 'mysql-travellers') await this.loadVerification(epoch, startedToken);
    } catch (error) {
      if (epoch === this._epoch && !token()) this.setData({ needsLogin: true });
      else if (epoch === this._epoch && token() === startedToken) this.setData({ error: message(error), needsLogin: error instanceof ApiError && error.status === 401 });
    } finally { if (epoch === this._epoch) this.setData({ loading: false }); }
  },
  async loadVerification(epoch: number, startedToken: string) {
    this.setData({ verificationError: '', verificationEnabled: false });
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
        this.setData({ verificationError: message(error), verificationEnabled: false });
      }
    }
  },
  login() { wx.navigateTo({ url: '/pages/login/index?returnTo=travellerEdit' }); },
  startAdd(isSelf: boolean) {
    if (this.data.busy || this.data.verificationBusy) return;
    this._genderChosen = false;
    this.setData({
      editing: true, formError: '', typeIndex: 0, numberHint: '', identityError: '', identityHint: '', passportErrors: { country: '', expiry: '' },
      identityStatusText: identityLabel('UNVERIFIED'),
      form: { ...blankForm, isSelf },
    });
  },
  changeGender(event: WechatMiniprogram.BaseEvent) {
    const gender = event.currentTarget.dataset.value;
    if (this.data.busy || (gender !== 'M' && gender !== 'F')) return;
    this._genderChosen = true;
    this.setData({ 'form.gender': gender });
  },
  changeDefault(event: WechatMiniprogram.SwitchChange) {
    if (!this.data.busy) this.setData({ 'form.isDefaultContact': event.detail.value });
  },
  startEdit(id: string) {
    if (this.data.busy || this.data.verificationBusy) return;
    const person = this.data.travellers.find(item => item.id === id);
    if (!person?.editable) return;
    this._genderChosen = !!person.gender;
    this.setData({
      identityStatusText: identityLabel(person.identityState || 'UNVERIFIED', person.documentType),
      identityError: '', identityHint: person.documentType === 'CN_ID' ? identityAgeHint(person.birthDate).hint : '',
      editing: true, formError: '', typeIndex: documentOptions.findIndex(option => option.key === person.documentType),
      numberHint: `原证件 ${person.documentNumberMasked}，留空保留`,
      passportErrors: { country: '', expiry: '' },
      form: {
        id: person.id, version: person.version, name: person.name, documentType: person.documentType,
        documentNumber: '', birthDate: person.birthDate, isSelf: person.isSelf,
        phone: person.phone || '', gender: person.gender || '', isDefaultContact: !!person.isDefaultContact,
        passportIssuingCountry: person.passportIssuingCountry || '', passportExpiryDate: person.passportExpiryDate || '',
      },
    });
  },
  field(event: WechatMiniprogram.Input) {
    if (this.data.busy) return;
    const field = String(event.currentTarget.dataset.field);
    if (field === 'name' || field === 'phone' || field === 'documentNumber' || field === 'passportIssuingCountry') {
      this.setData({ [`form.${field}`]: event.detail.value, passportErrors: { country: '', expiry: '' }, formError: '' });
      if (field === 'documentNumber') this.updateIdentity();
    }
  },
  changeType(event: WechatMiniprogram.PickerChange) {
    if (this.data.busy) return;
    const index = Number(event.detail.value), option = documentOptions[index];
    if (!option || index === this.data.typeIndex) return;
    this.setData({
      identityError: '', identityHint: '',
      typeIndex: index, 'form.documentType': option.key, 'form.documentNumber': '', 'form.birthDate': '', numberHint: '',
      'form.passportIssuingCountry': '', 'form.passportExpiryDate': '', passportErrors: { country: '', expiry: '' },
    });
  },
  updateIdentity() {
    this.setData(identityFormPreview(this.data.form, this._genderChosen));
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
  cancel() {
    if (this.data.busy) return;
    this.close();
  },
  close() {
    wx.navigateBack({ fail: () => wx.redirectTo({ url: '/pages/travellers/index' }) });
  },
  async save() {
    if (this.data.busy) return;
    const { form } = this.data;
    if (!form.name.trim() || (!form.documentNumber.trim() && !this.data.numberHint)
      || (form.documentType !== 'CN_ID' && !form.birthDate)) {
      this.setData({ formError: '请填写姓名、证件号码和所需出生日期' }); return;
    }
    this.updateIdentity();
    if (this.data.identityError) return;
    if (form.phone && !/^1[3-9]\d{9}$/.test(form.phone)) {
      this.setData({ formError: '请输入有效的手机号' });
      return;
    }
    const passportErrors = passportFieldErrors(form);
    this.setData({ passportErrors });
    if (passportErrors.country || passportErrors.expiry) return;
    const startedToken = token(), epoch = this._epoch;
    this.setData({ busy: true, formError: '' });
    try {
      const binding = this._isSelf && !form.id;
      const original = this.data.travellers.find(person => person.id === form.id);
      const verify = this.data.dataMode === 'mysql-travellers' && identitySaveNeedsConsent(
        form, original, this.data.verificationRequired || this.data.verificationEnabled,
      );
      if (verify) {
        const fingerprint = JSON.stringify(form);
        const retry = fingerprint === this._saveFingerprint && this._saveRetryUnknown;
        if (!this._saveKey || fingerprint !== this._saveFingerprint || retry) {
          const confirmation = await wx.showModal({
            title: retry ? '重新核验身份' : '核验乘车人身份',
            content: '将姓名和身份证号提供给腾讯云核对，请确认已取得乘车人授权。'
              + (retry ? '上次结果未明，本次将重新提交核验。' : ''),
            confirmText: '同意核验',
          });
          if (!confirmation.confirm || epoch !== this._epoch || token() !== startedToken) return;
          this._saveRetryUnknown = retry;
          this._saveKey = newRequestKey();
          this._saveFingerprint = fingerprint;
        }
      }
      if (epoch !== this._epoch || token() !== startedToken) return;
      await request(`/travellers${form.id ? `/${encodeURIComponent(form.id)}` : ''}`, 'POST', {
        ...form,
        ...(this._bookingKey ? { bookingKey: this._bookingKey } : {}),
        ...(verify ? { consent: 'IDENTITY_V1', requestKey: this._saveKey, retryUnknown: this._saveRetryUnknown } : {}),
        documentNumber: form.documentNumber.trim(),
        isDefaultContact: form.isDefaultContact === !!original?.isDefaultContact ? undefined : form.isDefaultContact,
        bindExisting: binding,
        phone: binding && !form.phone ? undefined : form.phone,
        gender: binding && !this._genderChosen && form.documentType !== 'CN_ID' ? undefined : form.gender,
        passportIssuingCountry: binding && !form.passportIssuingCountry ? undefined : form.passportIssuingCountry,
        passportExpiryDate: binding && !form.passportExpiryDate ? undefined : form.passportExpiryDate,
      });
      if (epoch !== this._epoch || token() !== startedToken) return;
      this.setData({ editing: false, form: { ...blankForm } });
      wx.showToast({ title: '已保存', icon: 'success' });
      this.close();
    } catch (error) {
      if (epoch === this._epoch && token() === startedToken) {
        this._saveRetryUnknown = message(error) === '实名核验结果未明确，请稍后重试';
        if (['实名核验服务暂不可用，请稍后重新核验', '核验服务鉴权失败，请联系客服',
          '核验服务限流，请稍后重试'].includes(message(error))) {
          this._saveKey = '';
        }
        this.setData({ formError: message(error) });
      }
    } finally {
      if (epoch === this._epoch && token() === startedToken) this.setData({ busy: false });
    }
  },
});
