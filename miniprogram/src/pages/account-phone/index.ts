import { onSessionChange, token } from '../../utils/session';
import type { PhoneEvent } from '../../utils/phone-fill';

Page({
  _unsubscribe: null as (() => void) | null,
  data: { phoneMasked: '', hasBoundPhone: false, ready: false },
  onLoad() { this._unsubscribe = onSessionChange(() => this.onHide()); },
  onHide() { this.setData({ phoneMasked: '', hasBoundPhone: false, ready: false }); },
  onUnload() { this._unsubscribe?.(); this.onHide(); },
  profile(event: WechatMiniprogram.CustomEvent<{ phoneMasked: string; hasBoundPhone: boolean }>) {
    if (token()) this.setData({ ...event.detail, ready: true });
  },
  bindPhone(event: PhoneEvent) {
    if (token()) this.setData({ phoneMasked: event.detail.phoneMasked || '', hasBoundPhone: true, ready: true });
  },
});
