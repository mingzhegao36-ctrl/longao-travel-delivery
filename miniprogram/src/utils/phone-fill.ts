import { onSessionChange, request, token, type Profile } from './session';
export interface PhoneEvent {
  detail: {
    phone?: string;
    phoneMasked?: string;
  };
}
interface Host {
  data: {
    disabled: boolean;
    busy: boolean;
    profile: Profile | null;
  };
  setData(value: {
    profile?: Profile | null;
    busy?: boolean;
    error?: string;
    needsLogin?: boolean;
  }): void;
  triggerEvent(name: string, detail: object): void;
}
interface State {
  epoch: number;
  visible: boolean;
  unsubscribe?: () => void;
}
const states = new WeakMap<Host, State>();
function state(host: Host) {
  let value = states.get(host);
  if (!value) {
    value = { epoch: 0, visible: false };
    states.set(host, value);
  }
  return value;
}
export function hidePhoneFill(host: Host, dispose = false) {
  const value = state(host);
  value.epoch++;
  value.visible = false;
  host.setData({ profile: null, busy: false, error: '', needsLogin: false });
  if (dispose) {
    value.unsubscribe?.();
    states.delete(host);
  }
}
export async function showPhoneFill(host: Host, retry = false) {
  const value = state(host);
  if (value.visible && !retry)
    return;
  value.visible = true;
  value.unsubscribe ??= onSessionChange(() => {
    const visible = value.visible;
    hidePhoneFill(host);
    if (visible)
      void showPhoneFill(host);
  });
  const epoch = ++value.epoch, session = token();
  host.setData({ profile: null, busy: false, error: '', needsLogin: !session });
  if (!session) {
    host.setData({ error: '请先登录后绑定或填入手机号' });
    return;
  }
  try {
    const profile = await request<Profile>('/auth/me');
    if (value.visible && epoch === value.epoch && token() === session) {
      host.setData({ profile: profile.role === 'USER' ? profile : null });
      if (profile.role === 'USER') {
        host.triggerEvent('profile', { phoneMasked: profile.phoneMasked || '', hasBoundPhone: !!profile.hasBoundPhone });
      } else {
        host.setData({ error: '请使用乘客身份绑定手机号' });
      }
    }
  }
  catch {
    // Never hide a failed account lookup behind a permanently disabled native button.
    if (value.visible && epoch === value.epoch && token() === session) {
      host.setData({ profile: null, error: '暂时无法读取登录状态，请重试' });
    }
  }
}
export async function fillPhone(host: Host, code?: string) {
  const value = state(host), session = token();
  if (!value.visible || !session || host.data.disabled || host.data.busy || host.data.profile?.role !== 'USER')
    return;
  const epoch = value.epoch;
  host.setData({ busy: true, error: '' });
  try {
    const result = code
      ? await request<{
        phone: string;
        phoneMasked: string;
      }>('/auth/wechat-phone', 'POST', { phoneCode: code })
      : await request<{
        phone: string;
        phoneMasked: string;
      }>('/auth/bound-phone');
    if (!value.visible || epoch !== value.epoch || token() !== session || host.data.disabled)
      return;
    if (!/^1[3-9]\d{9}$/.test(result.phone))
      throw new Error('invalid phone response');
    host.setData({ profile: { ...host.data.profile!, hasBoundPhone: true, phoneMasked: result.phoneMasked } });
    host.triggerEvent('filled', { phone: result.phone, phoneMasked: result.phoneMasked });
  }
  catch {
    if (value.visible && epoch === value.epoch && token() === session) {
      host.setData({ error: '手机号暂时无法获取，请稍后重试或手动填写' });
    }
  }
  finally {
    if (value.visible && epoch === value.epoch && token() === session)
      host.setData({ busy: false });
  }
}
