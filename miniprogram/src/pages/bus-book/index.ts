import { bookingContact, bookingMissing, demoBookingContact, fillBookingPhone } from '../../utils/booking-contact';
import type { PhoneEvent } from '../../utils/phone-fill';
import { openRefundRules, closeRefundRules } from '../../utils/refund-rules';
import { clearBookingSession, watchBookingSession } from '../../utils/booking-privacy';
import { cancelQuoteTimer, scheduleQuote, quoteDisplay } from '../../utils/booking-quote';
import { ApiError, localPreview, message, request, token, type Profile } from '../../utils/session';
import { price, bookingNotice, canBookRoute } from '../../utils/catalog';
import { documentLabel, type Traveller } from '../../utils/travellers';
import {
  partnerSource, bookingUrl, withBookingKey, clearPending, intermediateRefundNotice, newRequestKey, readPending, selectionQuery, writePending,
  type BookingParams, type BusOrder, type Selection, type Pricing,
} from '../../utils/bus-orders';
Page({
  showRefundRules() { openRefundRules(this); },
  closeRefundRules() { closeRefundRules(this); },
  _params: { tripId: '', fromId: '', toId: '' } as BookingParams, _epoch: 0, _owner: '', _requestKey: '', _quoteEpoch: 0,
  _quoteTimer: null as ReturnType<typeof setTimeout> | null,
  _contactEdited: false,
  _bookingKey: '',
  data: {
    refundRulesMode: '',
    paymentNotice: '支付能力待确认',
    refundNotice: '',
    couponIndex: 0,
    couponClaimId: '',
    couponNotice: '',
    couponLoading: false,
    coupons: [{ id: '', label: '不使用优惠券' }],
    discount: '',
    quote: null as Pricing | null,
    quoteLoading: false,
    quoteError: '',
    ticketRows: [] as ReturnType<typeof quoteDisplay>['ticketRows'],
    total: '',
    loading: true,
    busy: false,
    error: '',
    submitError: '',
    profile: null as Profile | null,
    selection: null as Selection | null,
    departure: '',
    fare: '',
    passengers: [] as (Traveller & { selected: boolean; documentLabel: string })[],
    selectedCount: 0,
    hasSelf: false,
    contactName: '',
    contactPhone: '',
    acknowledged: false,
    successId: '',
    pendingUrl: '',
    local: localPreview(),
  },
  onLoad(options: Record<string, string | undefined>) {
    watchBookingSession(this);
    this._params = { tripId: options.tripId || '', fromId: options.fromId || '', toId: options.toId || '' };
  },
  onShow() { if (!this.data.successId) void this.load(); },
  onHide() {
    cancelQuoteTimer(this);
    this._epoch++;
    this._quoteEpoch++;
    this.setData({ quote: null, ticketRows: [], quoteLoading: false, couponLoading: false });
  },
  onUnload() { clearBookingSession(this, true); },
  async load() {
    if (this.data.busy) return;
    cancelQuoteTimer(this);
    const epoch = ++this._epoch, startedToken = token();
    this._quoteEpoch++;
    this.setData({ quote:null, ticketRows:[], quoteError:'', loading: true, error: '', submitError: '', selection: null, profile: null, acknowledged: false, pendingUrl: '' });
    try {
      let profile: Profile | null = null;
      if (startedToken) {
        try { profile = await request<Profile>('/auth/me'); }
        catch (error) { if (!(error instanceof ApiError && error.status === 401)) throw error; }
      }
      if (epoch !== this._epoch || (profile && token() !== startedToken)) return;
      if (this._owner !== (profile?.id || '')) {
        this._contactEdited = false;
        this._bookingKey = '';
        this._owner = profile?.id || ''; this._requestKey = '';
        this.setData({ passengers: [], selectedCount: 0, hasSelf: false, contactName: '', contactPhone: '',couponIndex:0,couponClaimId:'',coupons:[{id:'',label:'不使用优惠券'}],couponNotice:'' });
      }
      this.setData({ profile });
      if (profile?.role === 'USER') {
        const pending = readPending(profile.id);
        if (pending) {
          const result = await request<{ order: BusOrder | null; ended?: boolean }>(
            '/orders/bus/by-request/' + encodeURIComponent(pending.requestKey),
          );
          if (epoch !== this._epoch || token() !== startedToken) return;
          if (result.order) {
            clearPending(profile.id, pending.requestKey);
            this.finish(result.order.id);
            return;
          }
          if (result.ended === true || pending.rejected === true) {
            clearPending(profile.id, pending.requestKey);
            this._requestKey = '';
            if (result.ended) this._bookingKey = '';
          } else {
            if (selectionQuery(pending) !== selectionQuery(this._params)) {
              this.setData({ pendingUrl: bookingUrl(pending), error: '上一次提交结果待核对。可核对后改选本班，已有订单会直接打开。' });
              return;
            }
            this._requestKey = pending.requestKey;
          }
        }
        const result = await request<{ travellers: Traveller[] }>('/travellers');
        if (epoch !== this._epoch || token() !== startedToken) return;
        if (!this._contactEdited) {
          this.setData(bookingContact(result.travellers));
        }
        const selectedIds = new Set(this.data.passengers.filter(person => person.selected).map(person => person.id));
        const passengers = result.travellers.map(person => ({ ...person, displayName: this.data.local ? person.name.replace(/^本机联调虚构/, '') : person.name, documentLabel: documentLabel(person.documentType), selected: person.isSelf || selectedIds.has(person.id) }));
        this.setData({ passengers, hasSelf: passengers.some(person => person.isSelf), selectedCount: passengers.filter(person => person.selected).length });
      }
      const selection = await request<Selection>(`/orders/bus/selection?${selectionQuery(this._params)}`);
      if (epoch !== this._epoch || (profile && token() !== startedToken)) return;
      const bookingEnabled = canBookRoute(this.data.local, selection.dataMode, selection.bookingEnabled, selection);
      if (!this.data.local && !bookingEnabled) throw new Error('本班次暂未开放购票');
      this.setData({
        selection,
        paymentNotice: bookingNotice(selection.dataMode, bookingEnabled, selection.paymentEnabled),
        refundNotice: intermediateRefundNotice(selection, selection.serverTime),
        departure: selection.departureAt.slice(0, 16).replace('T', ' '),
        fare: price(selection.referenceFareFen),
      });
      if(profile?.role==='USER') await this.refreshQuote();
    } catch (error) { if (epoch === this._epoch) this.setData({ error: message(error) }); }
    finally { if (epoch === this._epoch) this.setData({ loading: false }); }
  },
  login() { wx.navigateTo({ url: '/pages/login/index?returnTo=booking' }); },
  field(event: WechatMiniprogram.Input) {
    if (this.data.busy || this.data.successId) return;
    const field = String(event.currentTarget.dataset.field);
    if (field === 'contactName' || field === 'contactPhone') {
      this._contactEdited = true;
      this.setData({ [field]: event.detail.value });
    }
  },
  choosePassengers(event: WechatMiniprogram.CheckboxGroupChange) {
    if (this.data.busy || this.data.successId) return;
    const passengers = this.data.passengers.map(person => ({ ...person, selected: event.detail.value.includes(person.id) }));
    this.setData({ passengers, selectedCount: passengers.filter(person => person.selected).length, acknowledged: false });
    scheduleQuote(this, token);
  },
  async refreshQuote() {
    cancelQuoteTimer(this);
    const epoch = ++this._quoteEpoch;
    const startedToken = token();
    const selection = this.data.selection;
    const selected = this.data.passengers.filter(person => person.selected);
    this.setData({
      quote: null, ticketRows: [], quoteError: '', quoteLoading: false,
      acknowledged: false, total: '',
    });
    if (!selection || !this.data.profile || !selected.length) return;
    this.setData({ quoteLoading: true });
    try {
      if (selected.some(person => person.identityState === 'ARREARS')) {
        this._bookingKey ||= this._requestKey || newRequestKey();
      }
      const quote = await request<Pricing>('/orders/bus/quote', 'POST', {
        ...this._params,
        ...(this._bookingKey ? { bookingKey: this._bookingKey } : {}),
        selectionVersion: selection.selectionVersion,
        ...(this.data.couponClaimId ? { couponClaimId: this.data.couponClaimId } : {}),
        passengerRefs: selected.map(person => ({ id: person.id, version: person.version })),
      });
      if (epoch !== this._quoteEpoch || token() !== startedToken) return;
      this.setData(quoteDisplay(quote, price));
    } catch (error) {
      if (epoch === this._quoteEpoch && token() === startedToken) {
        this.setData({ quoteError: message(error) });
      }
    } finally {
      if (epoch === this._quoteEpoch) this.setData({ quoteLoading: false });
    }
  },
  async loadCoupons(){if(!this.data.local||this.data.busy||this.data.couponLoading||this._requestKey)return;const t=token(),epoch=this._epoch;this.setData({couponLoading:true,quoteError:''});try{const c=await request<{claims:{id:string;name:string;discountFen:number;minSpendFen:number}[];notice:string}>('/orders/bus/coupons');if(epoch!==this._epoch||t!==token())return;this.setData({coupons:[{id:'',label:'不使用优惠券'},...c.claims.map(x=>({id:x.id,label:x.name+' · 减 ¥'+price(x.discountFen)+' / 满 ¥'+price(x.minSpendFen)}))],couponNotice:c.notice,couponIndex:0,couponClaimId:''});await this.refreshQuote();}catch(e){if(epoch===this._epoch&&t===token())this.setData({quoteError:message(e)});}finally{if(epoch===this._epoch)this.setData({couponLoading:false});}},
  chooseCoupon(e:{detail:{value:string}}){if(this.data.busy||this._requestKey)return;const i=Number(e.detail.value),c=this.data.coupons[i];if(!c)return;this.setData({couponIndex:i,couponClaimId:c.id,acknowledged:false});void this.refreshQuote();},
  managePassengers() {
    if (this.data.busy) return;
    const url = this.data.hasSelf ? '/pages/travellers/index' : '/pages/traveller-edit/index?self=yes';
    if (!this.data.local) this._bookingKey ||= newRequestKey();
    wx.navigateTo({ url: withBookingKey(url, this.data.local ? '' : this._bookingKey) });
  },
  acknowledge(event: WechatMiniprogram.CheckboxGroupChange) { if (!this.data.busy && !this.data.successId) this.setData({ acknowledged: event.detail.value.includes('yes') }); },
  demo() { demoBookingContact(this); },
  fillPhone(event: PhoneEvent) { fillBookingPhone(this, event); },
  finish(id: string) {
    this.setData({ successId: id, submitError: '', error: '', pendingUrl: '' });
    wx.redirectTo({ url: `/pages/bus-order/index?id=${encodeURIComponent(id)}` });
  },
  openResult() { if (this.data.successId) this.finish(this.data.successId); },
  orders() { wx.switchTab({ url: '/pages/orders/index' }); },
  resume() { if (this.data.pendingUrl) wx.redirectTo({ url: this.data.pendingUrl }); },
  async changeBooking() {
    if (this.data.busy || !this.data.profile || !this.data.pendingUrl) return;
    const owner = this.data.profile.id;
    const pending = readPending(owner);
    if (!pending) {
      await this.load();
      return;
    }
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({ busy: true });
    try {
      const result = await request<{ order: BusOrder | null; ended: boolean }>(
        '/orders/bus/by-request/' + encodeURIComponent(pending.requestKey) + '/end', 'POST',
      );
      if (epoch !== this._epoch || token() !== startedToken) return;
      if (!result.order && result.ended !== true) throw new Error('原提交结果待核对');
      clearPending(owner, pending.requestKey);
      this._requestKey = '';
      this._bookingKey = '';
      if (result.order) {
        this.finish(result.order.id);
        return;
      }
    } catch (error) {
      if (epoch === this._epoch && token() === startedToken) {
        this.setData({ error: message(error) + '。请重新核对后改选本班。' });
      }
      return;
    } finally {
      this.setData({ busy: false });
    }
    await this.load();
  },
  async submit() {
    if (this.data.busy || this.data.successId) return;
    const { selection, profile } = this.data;
    if (!profile || profile.role !== 'USER' || !selection) return;
    const selected = this.data.passengers.filter(person => person.selected);
    const missing = bookingMissing(this.data, selected);
    if (missing) {
      this.setData({ submitError: missing });
      wx.showToast?.({ title: missing, icon: 'none' });
      return;
    }
    const passengerRefs = selected.map(person => ({ id: person.id, version: person.version }));
    const contact = { name: this.data.contactName.trim(), phone: this.data.contactPhone.trim() };
    if(!this.data.quote || this.data.quoteLoading){this.setData({submitError:'请先核对有效的票价与陪同关系'});return;}
    const startedToken = token();
    const retryingUnknown = Boolean(this._requestKey);
    this._requestKey ||= this._bookingKey || newRequestKey();
    const requestKey = this._requestKey;
    const pending = { ...this._params, requestKey };
    this.setData({ busy: true, submitError: '' });
    try {
      const source = partnerSource(readPending(profile.id), requestKey);
      writePending(profile.id, { ...pending, ...source });
      const order = await request<BusOrder>('/orders/bus', 'POST', {
        ...source,
        ...this._params, requestKey, selectionVersion: selection.selectionVersion, passengerRefs, contact,
        ...(this.data.quote.manualPassengerIds?.length ? { acknowledgedManualIds: this.data.quote.manualPassengerIds } : {}),
        acknowledged: true, ...(this.data.couponClaimId ? { couponClaimId: this.data.couponClaimId } : {}),
      });
      if (token() !== startedToken) return;
      clearPending(profile.id, requestKey);
      this.finish(order.id);
    } catch (error) {
      const rejected = !retryingUnknown && error instanceof ApiError && [400, 401, 403, 404, 409, 422].includes(error.status);
      if (rejected && readPending(profile.id)?.requestKey === requestKey) {
        writePending(profile.id, { ...pending, rejected: true });
        this.setData({ acknowledged: false, quote: null });
      }
      if (token() !== startedToken) {
        this.setData({ submitError: '登录已失效，请重新登录后核对订单', profile: null });
        return;
      }
      try {
        const result = await request<{ order: BusOrder | null }>(`/orders/bus/by-request/${encodeURIComponent(requestKey)}`);
        if (token() !== startedToken) return;
        if (result.order) {
          clearPending(profile.id, requestKey);
          this.finish(result.order.id);
          return;
        }
        if (rejected) {
          clearPending(profile.id, requestKey);
          this._requestKey = '';
          this.setData({ submitError: message(error) + '。本次未创建订单，可以改选班次。', acknowledged: false, quote: null });
          return;
        }
      } catch {
        // A lost response can precede commit. Keep the original key until recovery succeeds.
      }
      this.setData({ submitError: message(error) + '。请先核对原订单，或使用同一提交重试。' });
    } finally { this.setData({ busy: false }); }
  },
});
