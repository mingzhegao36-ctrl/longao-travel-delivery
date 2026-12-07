import { ForbiddenException } from '@nestjs/common';
import type { SqlExecutor } from './database.service.js';
import type { StaffGrant, StaffRecord } from './staff-types.js';
import { staffEnvironment } from './staff-permissions.js';
import { currentOwnerId, OWNER_GRANT_ID, OWNER_PERMISSION } from './admin-hierarchy.js';

export async function staffLink(tx: SqlExecutor, appid: string, subjectId: string, lock = false) {
  const environment = staffEnvironment(appid);
  return (await tx.query<{ staff_id: string; status: string }>(
    `SELECT staff_id,status FROM admin_staff_identity_links
     WHERE environment=$1 AND appid=$2 AND provider='WECHAT_AUTH_USER' AND provider_subject_id=$3`
      + (lock ? ' FOR UPDATE' : ''), [environment, appid, subjectId],
  )).rows[0];
}
export async function staffRecord(tx: SqlExecutor, appid: string, id: string, lock = false) {
  const row = (await tx.query<StaffRecord>(
    `SELECT staff_id,display_name,status,management_mode,auth_version,permissions_version,person_verified_at_ms
     FROM admin_staff_members WHERE environment=$1 AND appid=$2 AND staff_id=$3`
      + (lock ? ' FOR UPDATE' : ''), [staffEnvironment(appid), appid, id],
  )).rows[0];
  if (!row || row.management_mode !== 'STAFF_MANAGED') throw new ForbiddenException('员工关联已失效');
  return row;
}
export async function staffGrants(tx: SqlExecutor, appid: string, id: string, lock = false): Promise<StaffGrant[]> {
  const rows = (await tx.query<{
    grant_id: string; role: StaffGrant['role']; permission_code: string;
    scope_kind: StaffGrant['scope']['kind']; scope_id: string;
  }>(
    `SELECT grant_id,role,permission_code,scope_kind,scope_id FROM admin_staff_grants
     WHERE environment=$1 AND appid=$2 AND staff_id=$3 AND active=1
       AND granted_by<>'deployment.web-admin' ORDER BY grant_id`
      + (lock ? ' FOR UPDATE' : ''), [staffEnvironment(appid), appid, id],
  )).rows;
  const accountPermissions = [OWNER_PERMISSION, 'admin.accounts.manage', 'admin.accounts.recover'];
  const owner = rows.some(row => accountPermissions.includes(row.permission_code))
    ? await currentOwnerId(tx, appid, lock) : null;
  const effective = rows.filter(row => {
    if (row.permission_code === OWNER_PERMISSION) return owner === id && row.grant_id === OWNER_GRANT_ID;
    if (owner && owner !== id && accountPermissions.includes(row.permission_code)) return false;
    return true;
  });
  return effective.map(row => ({
    role: row.role, permission: row.permission_code, scope: { kind: row.scope_kind, id: row.scope_id }
  }));
}

// Revoked links still identify the historical person. Revocation must never
// erase separation-of-duty evidence or reactivate the old JSON office rights.
export async function canonicalActor(tx: SqlExecutor, appid: string, id: string) {
  const environment = staffEnvironment(appid);
  const [member, link] = await Promise.all([
    tx.query<{ staff_id: string }>(
      'SELECT staff_id FROM admin_staff_members WHERE environment=$1 AND appid=$2 AND staff_id=$3',
      [environment, appid, id],
    ),
    staffLink(tx, appid, id),
  ]);
  if (member.rows[0] && link && member.rows[0].staff_id !== link.staff_id) {
    throw new ForbiddenException('身份关联冲突，暂停资金操作');
  }
  return member.rows[0]?.staff_id || link?.staff_id || id;
}
