import { ForbiddenException } from '@nestjs/common';
import type { Identity, Role } from './access.js';
import { basePermissions } from './access.js';
import type { SqlExecutor } from './database.service.js';
import { grantMatches, staffEnvironment, staffIdentityEnabled } from './staff-permissions.js';
import type { StaffGrant } from './staff-types.js';

// Server-only metadata; never trust or serialize grant hints stored in old JSON.
const projected = new WeakMap<Identity, StaffGrant[]>();
export function targetPermission(u: Identity, role: Role, permission: string) {
  const grants = projected.get(u);
  return grants ? grants.some(grant => grantMatches(grant, role, permission)) : u.permissions.includes(permission);
}
interface ProjectionRow {
  provider_subject_id: string;
  link_status: string;
  staff_id: string | null;
  status: string;
  person_verified_at_ms: number | null;
  role: StaffGrant['role'] | null;
  permission_code: string;
  scope_kind: StaffGrant['scope']['kind'];
  scope_id: string;
}
export async function projectStaffTargets(tx: SqlExecutor, appid: string, users: Identity[], lock = false) {
  if (!staffIdentityEnabled() || !users.length) return users;
  const environment = staffEnvironment(appid);
  const grouped = new Map<string, ProjectionRow[]>();
  for (let offset = 0; offset < users.length; offset += 200) {
    const ids = users.slice(offset, offset + 200).map(u => u.id);
    const placeholders = ids.map((_, index) => '$' + (index + 3)).join(',');
    const rows = (await tx.query<ProjectionRow>(
      `SELECT l.provider_subject_id,l.status AS link_status,m.staff_id,m.status,m.person_verified_at_ms,
        g.role,g.permission_code,g.scope_kind,g.scope_id
       FROM admin_staff_identity_links l
       LEFT JOIN admin_staff_members m ON m.environment=l.environment AND m.appid=l.appid AND m.staff_id=l.staff_id
       LEFT JOIN admin_staff_grants g ON g.environment=m.environment AND g.appid=m.appid AND g.staff_id=m.staff_id AND g.active=1
       WHERE l.environment=$1 AND l.appid=$2 AND l.provider='WECHAT_AUTH_USER'
         AND l.provider_subject_id IN (${placeholders}) ORDER BY l.provider_subject_id,g.grant_id`
        + (lock ? ' FOR UPDATE' : ''), [environment, appid, ...ids],
    )).rows;
    for (const row of rows) {
      const list = grouped.get(row.provider_subject_id) || [];
      list.push(row);
      grouped.set(row.provider_subject_id, list);
    }
  }
  return users.map(user => {
    const rows = grouped.get(user.id);
    if (!rows) return user;
    if (!rows[0].staff_id) throw new ForbiddenException('员工关联记录不完整');
    const active = user.enabled && rows[0].link_status === 'ACTIVE'
      && rows[0].status === 'ACTIVE' && rows[0].person_verified_at_ms !== null;
    const grants: StaffGrant[] = active ? rows.filter(row => row.role !== null).map(row => ({
      role: row.role!, permission: row.permission_code, scope: { kind: row.scope_kind, id: row.scope_id }
    })) : [];
    const roles = [...new Set<Role>([
      ...(user.roles.includes('USER') ? ['USER' as const] : []), ...grants.map(grant => grant.role)
    ])];
    const result = {
      ...user, roles,
      permissions: [...new Set([
        ...(roles.includes('USER') ? basePermissions.USER.filter(value => user.permissions.includes(value)) : []),
        ...grants.filter(grant => grantMatches(grant, grant.role, grant.permission)).map(grant => grant.permission)
      ])]
    };
    projected.set(result, grants);
    return result;
  });
}
