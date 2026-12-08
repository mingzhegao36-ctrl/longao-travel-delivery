import type { CreateStaff, Grant, PermissionUpdate, Staff } from './staff-types';
import type { SetupScope } from './registration-code';

export function validatePassword(value: string) {
  if (value.length < 15 || value.length > 128 || new TextEncoder().encode(value).length > 512) {
    return '密码应为15–128个字符，且UTF-8编码不超过512字节。';
  }
  return '';
}

export function validateLogin(username: string, password: string) {
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    return '请输入3–32位小写字母、数字、点、下划线或短横线组成的员工账号。';
  }
  return validatePassword(password);
}

export interface Session {
  sessionId: string;
  createdAt: string;
  lastActivityAt: string;
  expiresAt: string;
  current: boolean;
}
export interface Me {
  shuttleMenu?: { key: string; label: string; path: string }[];
  environment?: string;
  localFixture?: boolean;
  principal: {
    staffId: string;
    displayName: string;
    role: 'ADMIN';
    grants: Grant[];
    authVersion: number;
    permissionsVersion: number;
    reauthExpiresAt: string | null;
  };
  session: Session;
  csrfToken: string;
}
export interface StaffConfirmCode {
  page: string;
  scene: string;
  envVersion: 'release' | 'trial' | 'develop';
  imageDataUrl: string;
}
export interface Recovery {
  requestId: string;
  staffId: string;
  state: string;
  expiresAt: string;
}
const messages: Record<string, string> = {
  WXACODE_CONFIG_INVALID: '小程序码配置未就绪，请检查微信应用凭据及版本配置。',
  WXACODE_UPSTREAM_FAILED: '微信小程序码生成失败，请稍后重试或联系管理员检查微信配置。',
  AUTH_FAILED: '账号或密码错误，或账号尚未开通。',
  SESSION_EXPIRED: '办公会话已失效，请重新登录。',
  PERMISSION_DENIED: '没有此项操作权限。',
  CSRF_INVALID: '安全校验未通过，请刷新页面重新登录。',
  REAUTH_REQUIRED: '当前服务版本尚未更新，请联系管理员完成前后端同步升级。',
  VERSION_CONFLICT: '账号已被其他操作更新，请刷新员工列表后重新确认。',
  IDEMPOTENCY_MISMATCH: '上一次操作尚需核对，请先恢复原操作结果。',
  IDENTITY_CONFLICT: '员工编号或登录账号已存在。',
  SELF_CHANGE_FORBIDDEN: '不能替其他员工完成本人操作、审核自己发起的恢复，或修改自己的权限及启停状态。',
  SCOPE_DENIED: '超出可委派权限，或资源范围无效。请联系负责授权的管理员。',
  INVALID_REQUEST: '填写内容不符合要求，请检查账号、原因及权限范围。',
  RATE_LIMITED: '请求过于频繁，请稍后重试。',
  AUTH_BUSY: '登录服务繁忙，请稍后重试。',
  DEPENDENCY_UNAVAILABLE: '服务暂时不可用，请稍后重试或联系管理员检查服务状态。',
  RESOURCE_NOT_FOUND: '记录不存在或不可访问。',
  OWNER_PROOF_REQUIRED: '本人凭证无效、已使用或已过期，请联系负责身份核验的人员。',
  RECOVERY_CHANNEL_UNAVAILABLE: '本人交付渠道不可用，未完成凭证交付，请联系负责身份核验的人员。',
  PREVIOUS_OPERATION_RECOVERED: '已找回上一次保存结果；本次修改尚未提交，请刷新记录后重新确认。',
};
export class ApiError extends Error {
  constructor(public readonly code: string, public readonly status: number, detail?: string) {
    super(messages[code] || detail || (status === 429 ? '请求过于频繁，请稍后重试。' : '请求未完成，请稍后重试。'));
  }
}

// Tokens stay in memory; the session secret is held only in an HttpOnly cookie.
export function createStaffApi(expired: () => void = () => undefined) {
  let csrf = '';
  let epoch = 0;
  const pending = new Map<string, { key: string; body: string }>();
  function clear() {
    epoch++;
    csrf = '';
    pending.clear();
  }
  async function request<T>(path: string, method = 'GET', body?: unknown, key?: string): Promise<T> {
    const generation = epoch;
    let response: Response;
    try {
      response = await fetch('/api' + path, {
        method, credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000),
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(method === 'GET' ? {} : { 'X-CSRF-Token': csrf }),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError('NETWORK_UNCERTAIN', 0);
    }
    if (generation !== epoch) throw new ApiError('SESSION_EXPIRED', 401);
    const value: unknown = await response.json().catch(() => null);
    if (generation !== epoch) throw new ApiError('SESSION_EXPIRED', 401);
    if (!response.ok) {
      const code = value && typeof value === 'object' && 'code' in value && typeof value.code === 'string'
        ? value.code : 'DEPENDENCY_UNAVAILABLE';
      if (response.status === 401 && code !== 'AUTH_FAILED') {
        clear();
        expired();
      }
      const detail = code === 'BUSINESS_REJECTED' && value && typeof value === 'object'
        && 'message' in value && typeof value.message === 'string' ? value.message : undefined;
      throw new ApiError(code, response.status, detail);
    }
    if (!value || typeof value !== 'object') throw new ApiError('NETWORK_UNCERTAIN', 0);
    return value as T;
  }
  async function me() {
    const generation = epoch;
    const result = await request<Me>('/admin-auth/me');
    if (generation !== epoch) throw new ApiError('SESSION_EXPIRED', 401);
    csrf = result.csrfToken;
    return result;
  }
  async function login(username: string, password: string) {
    clear();
    const generation = epoch;
    const challenge = await request<{ csrfToken: string }>('/admin-auth/csrf');
    if (generation !== epoch) throw new ApiError('SESSION_EXPIRED', 401);
    csrf = challenge.csrfToken;
    const result = await request<Me>('/admin-auth/login', 'POST', { username, password });
    if (generation !== epoch) throw new ApiError('SESSION_EXPIRED', 401);
    csrf = result.csrfToken;
    return result;
  }
  async function mutation<T = Staff>(path: string, method: string, action: string, target: string, body: unknown): Promise<T> {
    const slot = action + ':' + target;
    const encoded = JSON.stringify(body);
    let entry = pending.get(slot);
    if (entry) {
      try {
        const query = new URLSearchParams({ action, targetId: target });
        const prior = await request<{ result: T }>('/admin/operations/by-request/' + entry.key + '?' + query);
        pending.delete(slot);
        if (entry.body !== encoded) throw new ApiError('PREVIOUS_OPERATION_RECOVERED', 409);
        return prior.result;
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404) throw error;
        if (entry.body !== encoded) throw new ApiError('IDEMPOTENCY_MISMATCH', 409);
      }
    } else {
      entry = { key: crypto.randomUUID(), body: encoded };
      pending.set(slot, entry);
    }
    try {
      const result = await request<T>(path, method, body, entry.key);
      pending.delete(slot);
      return result;
    } catch (error) {
      // Network/5xx outcomes retain the same key. Known rejected requests can be corrected.
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) pending.delete(slot);
      throw error;
    }
  }
  return {
    clear, request, me, login, mutation,
    staffConfirmCode: (requestId?: string) => request<StaffConfirmCode>(
      '/admin/staff-confirm-code', 'POST', requestId === undefined ? {} : { requestId }),
    setupScope: () => request<SetupScope>('/admin-auth/setup-scope'),
    async completeCredential(mode: 'activate' | 'reset', token: string, newPassword: string) {
      clear();
      const generation = epoch;
      const challenge = await request<{ csrfToken: string }>('/admin-auth/csrf');
      if (generation !== epoch) throw new ApiError('SESSION_EXPIRED', 401);
      csrf = challenge.csrfToken;
      return request<{ ok: boolean }>('/admin-auth/' + mode, 'POST', { token, newPassword });
    },
    async logout() {
      await request('/admin-auth/logout', 'POST', {});
      clear();
    },
    list: (cursor = '') => request<{ items: Staff[]; nextCursor: string | null }>(
      '/admin/staff?' + new URLSearchParams({ limit: '100', ...(cursor ? { cursor } : {}) })),
    detail: (id: string) => request<Staff>('/admin/staff/' + encodeURIComponent(id)),
    create: (body: CreateStaff) => mutation('/admin/staff', 'POST', 'staff.create', body.employeeCode.toLowerCase(), body),
    invite: (id: string, tokenHash: string, expectedAuthVersion: number, reason: string) => mutation<Recovery>(
      '/admin/staff/' + encodeURIComponent(id) + '/activation-invitation', 'POST', 'staff.activation-invitation', id,
      { tokenHash, expectedAuthVersion, reason }),
    status: (id: string, enabled: boolean, expectedAuthVersion: number, reason: string) => mutation(
      '/admin/staff/' + id + (enabled ? '/enable' : '/disable'), 'POST', enabled ? 'staff.enable' : 'staff.disable',
      id, { expectedAuthVersion, reason }),
    permissions: (id: string, body: PermissionUpdate) => mutation(
      '/admin/staff/' + id + '/permissions', 'PUT', 'staff.permissions', id, body),
  };
}
export type StaffApi = ReturnType<typeof createStaffApi>;
