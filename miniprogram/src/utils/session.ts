import { cloudConfig } from '../config/cloud';
import { callCloudApi } from './cloud';
export type Role = 'USER' | 'MERCHANT' | 'ADMIN' | 'DRIVER';
export interface Profile {
  phoneMasked?: string;
  hasBoundPhone?: boolean;
  nickname?: string;
  avatarUrl?: string;
  profileVersion?: number;
  id: string; name: string; role: Role; roleName: string; demo: boolean; scope: string;
  roles: { role: Role; name: string }[]; merchantApproved?: boolean;
}
export interface ModuleItem { key: string; title: string; subtitle: string; symbol: string; role: Role; permission: string; available: boolean }
export interface RecordItem { id: string; module: string; title: string; subtitle: string; status: string; details: { label: string; value: string }[] }
export interface Dashboard { profile: Profile; modules: ModuleItem[]; notice: string; stats: { label: string; value: string }[]; recent: RecordItem[]; dataMode: string }
// Set an HTTPS API origin after deployment. AppSecret belongs only on the server.
const remoteOrigin = '';
export function localPreview(): boolean {
  try { return !cloudConfig.useInDevtools && wx.getDeviceInfo().platform === 'devtools' && wx.getAccountInfoSync().miniProgram.envVersion === 'develop'; }
  catch { return false; }
}
function origin() { return localPreview() ? 'http://127.0.0.1:3311' : remoteOrigin; }
function storageKey() { return `longao.session.v1:${localPreview() ? origin() : `cloud:${cloudConfig.environment}:${cloudConfig.service}`}`; }
// A session created before the current notice cannot grant consent to it.
const noticeVersion = '2026-12-06';
function consentKey() { return storageKey() + ':notice'; }
function hasLoginConsent() { return wx.getStorageSync(consentKey()) === noticeVersion; }
export function token(): string {
  if (!localPreview() && !hasLoginConsent()) return '';
  const value: unknown = wx.getStorageSync(storageKey());
  return typeof value === 'string' ? value : '';
}
// Page-only cleanup notifications; no tokens or credentials are sent to listeners.
const sessionListeners = new Set<() => void>();
export function onSessionChange(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => { sessionListeners.delete(listener); };
}
function notifySessionChange() {
  for (const listener of sessionListeners) {
    try { listener(); } catch { /* UI cleanup must not change authentication outcomes. */ }
  }
}
const loggedOutKey = 'longao.auth.loggedOut.v1';
let authEpoch = 0;
let silentLogin: Promise<void> | undefined;
let manualLogins = 0;
export function clearSession(manual = false) {
  authEpoch++;
  if (manual) {
    wx.setStorageSync(loggedOutKey, true);
    wx.removeStorageSync(consentKey());
  }
  wx.removeStorageSync(storageKey());
  notifySessionChange();
}
export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
export async function request<T>(path: string, method: 'GET' | 'POST' = 'GET', data?: Record<string, unknown>): Promise<T> {
  if (cloudConfig.localOnly && !localPreview()) throw new ApiError('独立联调版本仅限本机开发者工具使用', 503);
  if (!path.startsWith('/') || path.startsWith('//')) throw new ApiError('请求路径无效', 400);
  const currentToken = token();
  const header = { 'content-type': 'application/json', ...(currentToken ? { Authorization: `Bearer ${currentToken}` } : {}) };
  let res: { statusCode: number; data: unknown };
  try {
    res = localPreview()
      ? await new Promise<WechatMiniprogram.RequestSuccessCallbackResult>((resolve, reject) => wx.request({
        url: `${origin()}/api${path}`, method, data, timeout: 10000, header, success: resolve, fail: reject,
      }))
      : await callCloudApi(`/api${path}`, method, data, header);
  } catch {
    throw new ApiError(localPreview() ? '无法连接本地服务。请运行 npm run dev:roles，并检查开发者工具的本地调试设置。' : '云服务暂时无法连接，请稍后重试', 0);
  }
  if (res.statusCode >= 200 && res.statusCode < 300) return res.data as T;
  if (res.statusCode === 401 && token() === currentToken) clearSession();
  const body = res.data as { message?: string | string[] };
  throw new ApiError(typeof body?.message === 'string' ? body.message : '请求未完成，请重试', res.statusCode);
}
export async function loginDemo(accountId: string) {
  if (!localPreview()) throw new ApiError('演示登录仅供本地开发者工具使用', 403);
  const res = await request<{ token: string; profile: Profile }>('/auth/demo-login', 'POST', { accountId });
  authEpoch++;
  wx.setStorageSync(storageKey(), res.token);
  notifySessionChange();
  return res.profile;
}
async function exchangeWechat(current: () => boolean) {
  if (cloudConfig.localOnly) throw new ApiError('独立联调版本不连接微信登录', 503);
  const result = await new Promise<WechatMiniprogram.LoginSuccessCallbackResult>((resolve, reject) => wx.login({ success: resolve, fail: () => reject(new Error('微信登录未完成，请重试')) }));
  if (!current()) throw new ApiError('登录状态已变化，请重试', 409);
  if (!result.code) throw new ApiError('未取得微信登录凭证，请重试', 400);
  const res = await request<{ token: string; profile: Profile }>('/auth/wechat-login', 'POST', { code: result.code });
  return res;
}
export async function loginWechat() {
  const epoch = ++authEpoch;
  manualLogins++;
  try {
    const res = await exchangeWechat(() => epoch === authEpoch);
    if (epoch !== authEpoch) throw new ApiError('登录状态已变化，请重试', 409);
    wx.setStorageSync(storageKey(), res.token);
    wx.setStorageSync(consentKey(), noticeVersion);
    wx.removeStorageSync(loggedOutKey);
    notifySessionChange();
    return res.profile;
  } finally {
    manualLogins--;
  }
}
export function ensureSilentWechatLogin(): Promise<void> {
  if (localPreview() || cloudConfig.localOnly || !hasLoginConsent() || token() || wx.getStorageSync(loggedOutKey) || manualLogins) {
    return Promise.resolve();
  }
  if (silentLogin) return silentLogin;
  const epoch = authEpoch;
  silentLogin = (async () => {
    try {
      const res = await exchangeWechat(() => epoch === authEpoch);
      if (epoch !== authEpoch || token() || wx.getStorageSync(loggedOutKey)) return;
      wx.setStorageSync(storageKey(), res.token);
      authEpoch++;
      notifySessionChange();
    } catch {
      // Public browsing remains available when silent authentication fails.
      return;
    } finally {
      silentLogin = undefined;
    }
  })();
  return silentLogin;
}
export async function logout() {
  wx.setStorageSync(loggedOutKey, true);
  authEpoch++;
  const startedToken = token();
  await request('/auth/logout', 'POST');
  if (token() === startedToken) clearSession(true);
}
export function message(error: unknown) {
  if (!(error instanceof Error)) return '暂时无法加载，请重试';
  const text = error.message;
  // Keep business failures and uncertain transaction results; translate transport diagnostics only.
  if (/^Cannot (GET|POST|PUT|PATCH|DELETE)\s/i.test(text)) {
    return '页面暂不可用，请返回后重试';
  }
  if (/^(?:无法连接本地服务|云服务暂时无法连接|request:fail|ECONNREFUSED|ETIMEDOUT)/i.test(text)) {
    return '连接失败，请稍后重试';
  }
  if (/独立联调版本仅限本机|独立联调版本不连接微信|正式服务尚未配置/.test(text)) {
    return '服务暂未开放';
  }
  return text || '暂时无法加载，请重试';
}
export function openLogin() { wx.navigateTo({ url: '/pages/login/index' }); }
