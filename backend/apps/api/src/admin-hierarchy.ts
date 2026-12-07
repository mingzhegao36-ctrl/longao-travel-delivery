import type { SqlExecutor } from './database.service.js';
import { fail } from './admin-http.js';
import { staffEnvironment } from './staff-permissions.js';
import type { StaffGrant } from './staff-types.js';

// Only the first-owner invitation writes this reserved primary key within an app/environment.
export const OWNER_GRANT_ID = '00000000-0000-4000-8000-000000000001';
export const OWNER_PERMISSION = 'admin.accounts.owner';
export const delegableBusinessPermissions: readonly string[] = [
  'admin.catalog',
  'admin.orders.read',
  'admin.refunds.read',
  'admin.refunds.review',
];
export const ownerBusinessPermissions: readonly string[] = [
  'admin.accounts.manage',
  ...delegableBusinessPermissions,
];

export async function currentOwnerId(tx: SqlExecutor, appid: string, lock = false): Promise<string | null> {
  const marker = (await tx.query<{
    staff_id: string;
    role: string;
    permission_code: string;
    scope_kind: string;
    scope_id: string;
    active: number;
    granted_by: string;
  }>(
    `SELECT staff_id,role,permission_code,scope_kind,scope_id,active,granted_by
     FROM admin_staff_grants WHERE environment=$1 AND appid=$2 AND grant_id=$3`
      + (lock ? ' FOR UPDATE' : ''),
    [staffEnvironment(appid), appid, OWNER_GRANT_ID],
  )).rows[0];
  if (!marker) return null;
  if (marker.role !== 'ADMIN' || marker.permission_code !== OWNER_PERMISSION
    || marker.scope_kind !== 'PLATFORM' || marker.scope_id !== '*'
    || Number(marker.active) !== 1 || marker.granted_by !== 'owner.bootstrap') {
    fail(503, 'DEPENDENCY_UNAVAILABLE');
  }
  return marker.staff_id;
}

export function isOwnerGrant(grant: StaffGrant) {
  return grant.role === 'ADMIN' && grant.permission === OWNER_PERMISSION
    && grant.scope.kind === 'PLATFORM' && grant.scope.id === '*';
}
