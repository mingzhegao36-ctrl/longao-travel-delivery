import type { SqlExecutor } from './database.service.js';
import { staffEnvironment } from './staff-permissions.js';
import type { StaffGrant } from './staff-types.js';

export const webAdminUsername = 'admin';
export const webAdminCredentialName = 'longao_admin';
export const webAdminIssuer = 'deployment.web-admin';
export const webAdminGrantId = '00000000-0000-4000-8000-000000000002';

const permissions = [
  'admin.catalog',
  'admin.content.publish',
  'admin.support',
  'admin.checkin.configure',
  'admin.orders.read',
  'admin.refunds.read',
  'admin.refunds.apply',
  'admin.refunds.review',
  'admin.refunds.execute',
  'admin.refunds.confirm-own-review',
];

export async function webAdminGrants(tx: SqlExecutor, appid: string, staffId: string, lock = false): Promise<StaffGrant[]> {
  const { rows } = await tx.query(
    `SELECT g.grant_id FROM admin_staff_credentials c
     JOIN admin_staff_grants g USING(environment,appid,staff_id)
     WHERE c.environment=$1 AND c.appid=$2 AND c.staff_id=$3 AND c.username=$4
       AND g.grant_id=$5 AND g.granted_by=$6 AND g.active=1 AND g.role='ADMIN'
       AND g.permission_code='admin.web.login' AND g.scope_kind='PLATFORM' AND g.scope_id='*'`
       + (lock ? ' FOR UPDATE' : ''),
    [staffEnvironment(appid), appid, staffId, webAdminCredentialName, webAdminGrantId, webAdminIssuer],
  );
  if (rows.length !== 1) return [];
  return permissions.map(permission => ({ role: 'ADMIN', permission, scope: { kind: 'PLATFORM', id: '*' } }));
}
