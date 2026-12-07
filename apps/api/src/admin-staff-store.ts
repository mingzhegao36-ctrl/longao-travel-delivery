import type { SqlExecutor } from './database.service.js';
import { config, fail } from './admin-http.js';
import { staffGrants } from './staff-store.js';

export async function staffView(tx: SqlExecutor, id: string) {
  const c = config();
  const row = (await tx.query<{
    staff_id: string; employee_code: string; display_name: string; username: string | null;
    status: string; auth_version: number; permissions_version: number;
  }>(
    `SELECT m.staff_id,m.employee_code,m.display_name,m.status,m.auth_version,m.permissions_version,c.username
     FROM admin_staff_members m LEFT JOIN admin_staff_credentials c
       ON c.environment=m.environment AND c.appid=m.appid AND c.staff_id=m.staff_id
     WHERE m.environment=$1 AND m.appid=$2 AND m.staff_id=$3`, [c.environment, c.appid, id],
  )).rows[0];
  if (!row) fail(404, 'RESOURCE_NOT_FOUND');
  return {
    staffId: row.staff_id, employeeCode: row.employee_code, displayName: row.display_name,
    username: row.username || '', status: row.status,
    authVersion: Number(row.auth_version), permissionsVersion: Number(row.permissions_version),
    grants: await staffGrants(tx, c.appid, id),
  };
}
