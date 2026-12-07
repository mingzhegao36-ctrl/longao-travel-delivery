import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import type { Principal, Role } from './access.js';
import type { StaffGrant, StaffResource } from './staff-types.js';

export function staffIdentityEnabled() {
  const store = process.env.STAFF_IDENTITY_STORE;
  if (store && store !== 'mysql') throw new ServiceUnavailableException('员工身份存储配置无效');
  return store === 'mysql';
}
export function staffEnvironment(appid: string) {
  const environment = process.env.CBR_ENV_ID;
  if (!staffIdentityEnabled() || process.env.DATABASE_DRIVER !== 'mysql'
    || !environment || !/^[A-Za-z0-9_-]{1,32}$/.test(environment)
    || !appid || appid !== process.env.WECHAT_APP_ID) {
    throw new ServiceUnavailableException('员工身份作用域尚未就绪');
  }
  return environment;
}
export function grantMatches(grant: StaffGrant, role: Role, permission: string, resource: StaffResource = {}) {
  if (grant.role !== role || grant.permission !== permission) return false;
  const { kind, id } = grant.scope;
  if (kind === 'PLATFORM') return id === '*';
  if (kind === 'MERCHANT') return !!resource.merchantId && id === resource.merchantId;
  if (kind === 'TRIP') return !!resource.tripId && id === resource.tripId;
  if (kind === 'STATION') return !!resource.stationId && id === resource.stationId;
  return kind === 'SELF' && !!resource.staffId && id === resource.staffId;
}
export function requireStaffPermission(p: Principal, permission: string, resource: StaffResource = {}, candidate = false) {
  if (!p.identity.enabled || !p.identity.roles.includes(p.role)) throw new ForbiddenException('员工身份已失效');
  const allowed = p.staff
    ? p.staff.grants.some(grant => candidate
      ? grant.role === p.role && grant.permission === permission
      : grantMatches(grant, p.role, permission, resource))
    : p.identity.permissions.includes(permission);
  if (!allowed) throw new ForbiddenException('无此操作权限或数据范围');
}
