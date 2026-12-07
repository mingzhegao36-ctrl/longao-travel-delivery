import type { SqlExecutor } from './database.service.js';

export async function countPassengerUsers(db: SqlExecutor, appid: string) {
  return (await db.query<{ total: unknown }>(
    `SELECT COUNT(*) AS total FROM auth_users WHERE appid=$1
     AND JSON_CONTAINS(JSON_EXTRACT(identity,'$.roles'),'"USER"')=1`, [appid],
  )).rows[0]?.total;
}

export async function readStaffLinkedOwners(tx: SqlExecutor, environment: string, appid: string, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const slots = ids.map((_, index) => '$' + (index + 3)).join(',');
  const links = await tx.query<{ provider_subject_id: string }>(
    `SELECT provider_subject_id FROM admin_staff_identity_links WHERE environment=$1 AND appid=$2
     AND provider='WECHAT_AUTH_USER' AND provider_subject_id IN (${slots})`, [environment, appid, ...ids],
  );
  return new Set(links.rows.map(r => r.provider_subject_id));
}
