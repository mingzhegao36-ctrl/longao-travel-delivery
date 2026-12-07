import { showPhoneFill, hidePhoneFill, fillPhone } from '../../utils/phone-fill';
import { openLogin, type Profile } from '../../utils/session';
Component({
  properties: { disabled: Boolean, replace: Boolean, label: { type: String, value: '微信填入' } },
  data: { profile: null as Profile | null, busy: false, error: '', needsLogin: false },
  lifetimes: {
    attached() { void showPhoneFill(this); },
    detached() { hidePhoneFill(this, true); },
  },
  pageLifetimes: {
    show() { void showPhoneFill(this); },
    hide() { hidePhoneFill(this); },
  },
  methods: {
    login() {
      openLogin();
    },
    retry() {
      void showPhoneFill(this, true);
    },
    fill() { void fillPhone(this); },
    bindPhone(event: WechatMiniprogram.CustomEvent<{
      code?: string;
    }>) {
      if (event.detail.code)
        void fillPhone(this, event.detail.code);
    },
  },
});
