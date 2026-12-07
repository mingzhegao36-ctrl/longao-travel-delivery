type Decision = {
  event: 'agree' | 'disagree';
  buttonId?: string;
};
type Resolve = (decision: Decision) => void;
interface Host {
  setData(value: {
    visible: boolean;
  }): void;
}
let installed = false;
let active: Host | undefined;
let pending: Resolve[] = [];
export function showPrivacyHost(host: Host) {
  active = host;
  if (installed || typeof wx.onNeedPrivacyAuthorization !== 'function')
    return;
  // The installed typings still describe this listener as GeneralCallbackResult.
  const subscribe = wx.onNeedPrivacyAuthorization as unknown as (listener: (resolve: Resolve) => void) => void;
  subscribe.call(wx, resolve => {
    if (!active) {
      resolve({ event: 'disagree' });
      return;
    }
    pending.push(resolve);
    active.setData({ visible: true });
  });
  installed = true;
}
export function settlePrivacy(host: Host, agree: boolean) {
  if (host !== active)
    return;
  const callbacks = pending;
  pending = [];
  host.setData({ visible: false });
  for (const resolve of callbacks) {
    try {
      resolve(agree ? { buttonId: 'agree-btn', event: 'agree' } : { event: 'disagree' });
    }
    catch {
      continue;
    } // One expired platform request must not strand other requests.
  }
}
export function hidePrivacyHost(host: Host) {
  if (host !== active)
    return;
  settlePrivacy(host, false);
  active = undefined;
}
export function openPrivacyContract() {
  const fallback = () => wx.navigateTo({ url: '/pages/agreement-detail/index?key=privacy' });
  if (typeof wx.openPrivacyContract !== 'function') {
    fallback();
    return;
  }
  try {
    wx.openPrivacyContract({ fail: fallback });
  }
  catch {
    fallback();
  }
}
