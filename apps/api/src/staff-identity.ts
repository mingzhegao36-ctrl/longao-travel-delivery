import { webAdminGrants } from './web-admin-access.js';
import { ForbiddenException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { Identity, Principal, Role } from './access.js';
import { basePermissions } from './access.js';
import type { SqlExecutor } from './database.service.js';
import { grantMatches, staffEnvironment, staffIdentityEnabled } from './staff-permissions.js';
import { canonicalActor, staffGrants, staffLink, staffRecord } from './staff-store.js';
import type { StaffContext, StaffRecord } from './staff-types.js';

export function parseWechatIdentity(row: { id: string; identity: unknown }): Identity {
  let value = row.identity;
  try {
    if (typeof value === 'string') value = JSON.parse(value);
  } catch {
    throw new UnauthorizedException('账号身份无效');
  }
  const u = value as Identity | undefined;
  if (!u || typeof u.name !== 'string' || typeof u.enabled !== 'boolean'
    || !Array.isArray(u.roles) || !u.roles.every(role => ['USER', 'ADMIN', 'MERCHANT', 'DRIVER'].includes(role))
    || !Array.isArray(u.permissions) || !u.permissions.every(permission => typeof permission === 'string')) {
    throw new UnauthorizedException('账号身份无效');
  }
  return { ...u, id: row.id };
}
function context(member: StaffRecord, appid: string, source: StaffContext['source'], grants: StaffContext['grants']): StaffContext {
  return {
    source, environment: staffEnvironment(appid), appid, staffId: member.staff_id,
    canonicalActorId: member.staff_id, authVersion: Number(member.auth_version),
    permissionsVersion: Number(member.permissions_version), grants
  };
}
function officeActive(member: StaffRecord) {
  return member.status === 'ACTIVE' && member.person_verified_at_ms !== null;
}

export async function resolveWechatIdentity(
  tx: SqlExecutor, appid: string, identity: Identity, role: Role | undefined, tokenHash: string, lock = false,
): Promise<Principal> {
  if (!identity.enabled) throw new UnauthorizedException('账号已停用');
  const link = staffIdentityEnabled() ? await staffLink(tx, appid, identity.id) : undefined;
  if (!link) {
    role ??= identity.roles.includes('USER') ? 'USER' : identity.roles[0];
    if (!role || !identity.roles.includes(role)) throw new UnauthorizedException('身份已失效');
    return { identity, role, tokenHash, demo: false };
  }
  const member = await staffRecord(tx, appid, link.staff_id, lock);
  // Lock member before link/grants/session; mutations use the same member-first order.
  const currentLink = lock ? await staffLink(tx, appid, identity.id, true) : link;
  if (!currentLink || currentLink.staff_id !== member.staff_id) throw new UnauthorizedException('身份关联已变化');
  const active = officeActive(member) && currentLink.status === 'ACTIVE';
  const grants = active ? await staffGrants(tx, appid, member.staff_id, lock) : [];
  const roles: Role[] = [...new Set<Role>([
    ...(identity.roles.includes('USER') ? ['USER' as const] : []), ...grants.map(grant => grant.role)
  ])];
  // A UUID grant order must not choose a different office role on each registration.
  role ??= (['USER', 'ADMIN', 'MERCHANT', 'DRIVER'] as const).find(candidate => roles.includes(candidate));
  if (!role || !roles.includes(role)) throw new UnauthorizedException('员工已停用或办公角色已撤销');
  const permissions = role === 'USER' ? basePermissions.USER.filter(value => identity.permissions.includes(value))
    : grants.filter(grant => grantMatches(grant, role, grant.permission)).map(grant => grant.permission);
  return {
    identity: { ...identity, roles, permissions: [...new Set(permissions)] }, role, tokenHash, demo: false,
    staff: context(member, appid, 'WECHAT', grants)
  };
}

export async function wechatPrincipalByHash(tx: SqlExecutor, appid: string, tokenHash: string, lock = false) {
  const query = `SELECT u.id,u.identity,s.role FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at>UTC_TIMESTAMP(3) AND u.appid=$2`;
  const row = (await tx.query<{ id: string; identity: unknown; role: Role }>(query, [tokenHash, appid])).rows[0];
  if (!row) throw new UnauthorizedException('登录已失效');
  const principal = await resolveWechatIdentity(tx, appid, parseWechatIdentity(row), row.role, tokenHash, lock);
  if (lock) {
    // A locking read is current even when the business transaction already opened a repeatable-read snapshot.
    const current = (await tx.query<{ id: string; identity: unknown; role: Role }>(
      query + ' FOR UPDATE', [tokenHash, appid],
    )).rows[0];
    if (!current || current.id !== row.id || current.role !== row.role) {
      throw new UnauthorizedException('会话已撤销或切换身份');
    }
    return resolveWechatIdentity(tx, appid, parseWechatIdentity(current), current.role, tokenHash, true);
  }
  return principal;
}

interface WebSession {
  staff_id: string;
  role: Role;
  auth_version: number;
  permissions_version: number;
  absolute_expires_at_ms: number;
  last_activity_at_ms: number;
  revoked_at_ms: number | null;
}
export async function staffPrincipalByHash(tx: SqlExecutor, appid: string, tokenHash: string, lock = false): Promise<Principal> {
  const environment = staffEnvironment(appid);
  if (!/^[a-f0-9]{64}$/.test(tokenHash)) throw new UnauthorizedException('登录已失效');
  const query = `SELECT staff_id,role,auth_version,permissions_version,absolute_expires_at_ms,
    last_activity_at_ms,revoked_at_ms FROM admin_web_sessions
    WHERE environment=$1 AND appid=$2 AND token_hash=$3`;
  let session = (await tx.query<WebSession>(query, [environment, appid, tokenHash])).rows[0];
  if (!session) throw new UnauthorizedException('登录已失效');
  const member = await staffRecord(tx, appid, session.staff_id, lock);
  if (lock) session = (await tx.query<WebSession>(query + ' FOR UPDATE', [environment, appid, tokenHash])).rows[0];
  if (!session || session.staff_id !== member.staff_id || !officeActive(member)
    || session.revoked_at_ms !== null || Number(session.absolute_expires_at_ms) <= Date.now()
    || Number(session.last_activity_at_ms) <= Date.now() - 30 * 60 * 1000
    || Number(session.last_activity_at_ms) > Date.now()
    || Number(session.auth_version) !== Number(member.auth_version)
    || Number(session.permissions_version) !== Number(member.permissions_version)
    || session.role !== 'ADMIN') throw new UnauthorizedException('员工会话已失效');
  const grants = await webAdminGrants(tx, appid, member.staff_id, lock);
  const roles = [...new Set(grants.map(grant => grant.role))];
  if (!roles.includes(session.role)) throw new ForbiddenException('办公角色已撤销');
  return {
    identity: {
      id: member.staff_id, name: member.display_name, roles, enabled: true,
      permissions: grants.filter(grant => grantMatches(grant, session.role, grant.permission)).map(grant => grant.permission)
    },
    role: session.role, tokenHash, demo: false, staff: context(member, appid, 'WEB_STAFF', grants)
  };
}

export async function refreshStaffPrincipal(tx: SqlExecutor, appid: string, p: Principal, lock = false) {
  if (!staffIdentityEnabled()) {
    if (p.staff) throw new ServiceUnavailableException('已纳管身份不能回落到旧授权');
    return p;
  }
  if (p.demo) throw new ForbiddenException('员工身份层不接受演示会话');
  if (p.staff && (p.staff.appid !== appid || p.staff.environment !== staffEnvironment(appid))) {
    throw new ForbiddenException('员工环境不匹配');
  }
  const current = p.staff?.source === 'WEB_STAFF'
    ? await staffPrincipalByHash(tx, appid, p.tokenHash, lock)
    : await wechatPrincipalByHash(tx, appid, p.tokenHash, lock);
  if (current.role !== p.role || current.identity.id !== p.identity.id
    || (p.staff && (current.staff?.staffId !== p.staff.staffId
      || current.staff.authVersion !== p.staff.authVersion
      || current.staff.permissionsVersion !== p.staff.permissionsVersion))) {
    throw new UnauthorizedException('权限或身份已变化，请重新进入工作台');
  }
  return current;
}

export async function sameStaffActor(tx: SqlExecutor, appid: string, left: string, right: string) {
  if (left === right) return true;
  if (!staffIdentityEnabled()) return false;
  return await canonicalActor(tx, appid, left) === await canonicalActor(tx, appid, right);
}

export async function requireKnownStaffActor(tx: SqlExecutor, appid: string, id: string) {
  if (!staffIdentityEnabled()) return;
  const member = await staffRecord(tx, appid, await canonicalActor(tx, appid, id));
  if (member.person_verified_at_ms === null) throw new ForbiddenException('须先核验原审核人员身份');
}
