export async function createRegistrationCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const publicCode = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  return { token, publicCode };
}

export interface SetupScope {
  environment: string;
  appid: string;
  issuedAt: number;
}

export function firstOwnerApproval(origin: string, scope: SetupScope, publicCode: string, mode: 'activate' | 'reset' = 'activate') {
  if (!scope.environment || !scope.appid || !Number.isSafeInteger(scope.issuedAt)) {
    throw new Error('工作台尚未提供开通信息。');
  }
  const version = mode === 'reset' ? 'v1-reset' : 'v1';
  return [version, origin, scope.environment, scope.appid, 'longao_admin', scope.issuedAt, publicCode].join('|');
}
