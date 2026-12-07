import { SELF_OPERATED_FLEET, SELF_OPERATED_NAME, isSelfOperatedDriver, verifySelfOperatedDrivers } from './self-operated-fleet.js';
import { readableAccountPhone } from './account-phone-crypto.js';
import { ForbiddenException } from '@nestjs/common';
import type { Identity, Principal, Role } from './access.js';
import type { SqlExecutor } from './database.service.js';
import { refreshStaffPrincipal } from './staff-identity.js';
import { staffIdentityEnabled } from './staff-permissions.js';
import { projectStaffTargets, targetPermission } from './staff-targets.js';
export interface CheckinIdentityBinding {
  driverId: string;
  merchantId: string;
  driverAccountId?: string;
  merchantAccountId?: string;
  operatorKind?: 'SELF_OPERATED';
}
export function validIdentity(value: unknown): value is Omit<Identity, 'id'> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return false;
  const u = value as Record<string, unknown>;
  const roles = ['USER', 'MERCHANT', 'ADMIN', 'DRIVER'];
  return typeof u.name === 'string' && typeof u.enabled === 'boolean'
    && Array.isArray(u.roles) && u.roles.every(role => roles.includes(role))
    && Array.isArray(u.permissions) && u.permissions.every(p => typeof p === 'string')
    && (u.driverId === undefined || typeof u.driverId === 'string')
    && (u.merchantId === undefined || typeof u.merchantId === 'string')
    && (u.fleetKind === undefined || u.fleetKind === 'SELF_OPERATED')
    && (u.merchantApproved === undefined || typeof u.merchantApproved === 'boolean');
}
function identity(row: {
  id: string;
  identity: unknown;
}): Identity | undefined {
  const parsed: unknown = typeof row.identity === 'string' ? JSON.parse(row.identity) : row.identity;
  return validIdentity(parsed) ? {
    ...parsed, id: row.id
  } : undefined;
}
export async function loadCloudIdentities(tx: SqlExecutor, appid: string, ids?: string[]) {
  if (ids && !ids.length)
    return [];
  const filter = ids ? ' AND id IN (' + ids.map((_, i) => '$' + (i + 2)).join(',') + ')' : '';
  const rows = (await tx.query<{
    id: string;
    identity: unknown;
  }>('SELECT id,identity FROM auth_users WHERE appid=$1' + filter + ' ORDER BY id', [appid, ...(ids || [])])).rows;
  const users = rows.flatMap(row => {
    const u = identity(row);
    return u ? [u] : [];
  });
  return verifySelfOperatedDrivers(tx, appid, await projectStaffTargets(tx, appid, users));
}
export async function loadCloudIdentity(tx: SqlExecutor, appid: string, id: string, lock = false) {
  const row = (await tx.query<{
    id: string;
    identity: unknown;
  }>('SELECT id,identity FROM auth_users WHERE appid=$1 AND id=$2' + (lock ? ' FOR UPDATE' : ''), [appid, id])).rows[0];
  const u = row ? identity(row) : undefined;
  return u ? (await verifySelfOperatedDrivers(tx, appid, await projectStaffTargets(tx, appid, [u], lock), lock))[0] : undefined;
}
export function isApprovedCarrier(u: Identity) {
  return u.enabled && u.roles.includes('MERCHANT')
    && !!u.merchantId?.trim() && u.merchantId !== SELF_OPERATED_FLEET && u.merchantApproved === true;
}
export function isCheckinStaff(u: Identity, role: Role) {
  return u.enabled && u.roles.includes(role) && ((role === 'DRIVER' && !!u.driverId?.trim() && !!u.merchantId?.trim()
    && targetPermission(u, role, 'driver.tasks')
    && (u.merchantId !== SELF_OPERATED_FLEET || isSelfOperatedDriver(u)))
    || (['ADMIN', 'MERCHANT'].includes(role) && targetPermission(u, role, 'station.checkin')
      && (role !== 'MERCHANT' || isApprovedCarrier(u))));
}
export function matchesPlan(u: Identity, role: Role, plan: CheckinIdentityBinding) {
  return isCheckinStaff(u, role)
    && (role !== 'DRIVER' || (u.id === plan.driverAccountId
      && u.driverId === plan.driverId && u.merchantId === plan.merchantId))
    && (role !== 'MERCHANT' || u.merchantId === plan.merchantId);
}
export function qualifiedBinding(users: Identity[], driverId: string, merchantId: string) {
  const drivers = users.filter(u => isCheckinStaff(u, 'DRIVER')
    && u.driverId === driverId && u.merchantId === merchantId);
  if (merchantId === SELF_OPERATED_FLEET) {
    if (drivers.length !== 1 || !isSelfOperatedDriver(drivers[0]!)) {
      throw new ForbiddenException('自营司机尚未通过管理员邀请及手机号绑定');
    }
    return { driverAccountId: drivers[0]!.id, operatorKind: 'SELF_OPERATED' as const };
  }
  const merchant = users.find(u => isApprovedCarrier(u) && u.merchantId === merchantId);
  // Ambiguous driver bindings and absent approval evidence must never be inferred from the form.
  if (drivers.length !== 1 || !merchant) {
    throw new ForbiddenException('缺少有效司机归属或已审核承运商家账号依据，不能建立核销安排');
  }
  return {
    driverAccountId: drivers[0].id, merchantAccountId: merchant.id
  };
}
export function qualifiedDriverChoices(users: Identity[], appid?: string) {
  const choices = [];
  const names = new Map(users.map(user => [user.id, user.name]));
  for (const person of users.filter(user => isCheckinStaff(user, 'DRIVER'))) {
    try {
      const binding = qualifiedBinding(users, person.driverId!, person.merchantId!);
      const nickname = person.userProfile?.nickname;
      const displayName = (typeof nickname === 'string' && nickname.trim()) || person.name;
      const phone = readableAccountPhone(person.userProfile?.encryptedPhone, appid, person.id);
      const fleetName = binding.operatorKind === 'SELF_OPERATED' ? SELF_OPERATED_NAME : names.get(binding.merchantAccountId!);
      choices.push({
        accountId: person.id,
        driverId: person.driverId!,
        merchantId: person.merchantId!,
        label: displayName + '（' + (phone || '未登记手机 · ' + person.id.slice(-6)) + '）· ' + fleetName,
      });
    } catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
    }
  }
  return choices;
}
export function planIdentitiesMatch(driver: Identity | undefined, merchant: Identity | undefined, plan: CheckinIdentityBinding) {
  if (!driver || !matchesPlan(driver, 'DRIVER', plan)) return false;
  if (plan.operatorKind === 'SELF_OPERATED') {
    return plan.merchantId === SELF_OPERATED_FLEET && !plan.merchantAccountId && isSelfOperatedDriver(driver);
  }
  return plan.merchantId !== SELF_OPERATED_FLEET && !!merchant
    && isApprovedCarrier(merchant) && merchant.merchantId === plan.merchantId;
}
export async function requirePlanIdentities(tx: SqlExecutor, appid: string, plan: CheckinIdentityBinding, lock = false) {
  if (!plan.driverAccountId || (plan.operatorKind !== 'SELF_OPERATED' && !plan.merchantAccountId)) {
    throw new ForbiddenException('核销安排缺少账号资格依据，请重新确认');
  }
  const driver = await loadCloudIdentity(tx, appid, plan.driverAccountId, lock);
  const merchant = plan.merchantAccountId ? await loadCloudIdentity(tx, appid, plan.merchantAccountId, lock) : undefined;
  if (!planIdentitiesMatch(driver, merchant, plan)) {
    throw new ForbiddenException('司机归属或承运商家审核状态已变化，请重新确认核销安排');
  }
}
export async function requireCloudActor(tx: SqlExecutor, appid: string, p: Principal, lock = false) {
  if (p.demo)
    throw new ForbiddenException('云核销不接受本地演示身份');
  if (staffIdentityEnabled() || p.staff) {
    const identity = (await refreshStaffPrincipal(tx, appid, p, lock)).identity;
    return (await verifySelfOperatedDrivers(tx, appid, [identity], lock))[0]!;
  }
  const u = await loadCloudIdentity(tx, appid, p.identity.id, lock);
  if (!u?.enabled || !u.roles.includes(p.role))
    throw new ForbiddenException('当前账号已停用或身份已变更');
  return u;
}
export async function requireCheckinManager(tx: SqlExecutor, appid: string, p: Principal, lock = false) {
  const u = await requireCloudActor(tx, appid, p, lock);
  if (p.role !== 'ADMIN' || !u.permissions.includes('admin.checkin.manage')) {
    throw new ForbiddenException('当前账号无班次核销授权管理权限');
  }
  return u;
}
