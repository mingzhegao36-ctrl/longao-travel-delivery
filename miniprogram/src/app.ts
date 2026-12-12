import { enterPartner } from './utils/partner';
import { request, token, ensureSilentWechatLogin } from './utils/session';
App({
  onLaunch() {
    void ensureSilentWechatLogin();
  },
  onShow(options: { query?: Record<string, string>; scene?: number }) {
    const scene = enterPartner(options);
    if (!scene) return;
    void ensureSilentWechatLogin().then(() => {
      if (token()) return request('/orders/bus/partner-scan', 'POST', { scene });
    }).catch(() => {
      // Scan telemetry must never block public browsing or booking.
    });
  },
});
