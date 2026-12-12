import { partnerAccess } from './bus-partners.js';
import { allowed } from './admin-business-policy.js';
import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from './database.service.js';
import { staffPrincipalByHash } from './staff-identity.js';
import { config, cookie, equal, fail, header, origin, sha, signed } from './admin-http.js';
import type { AdminRequest } from './admin-http.js';
import type { Principal } from './access.js';

export interface WebSession {
  session_id: string;
  staff_id: string;
  token_hash: string;
  csrf_hash: string;
  created_at_ms: number;
  last_activity_at_ms: number;
  absolute_expires_at_ms: number;
  reauth_at_ms: number | null;
}
export function sessionCsrf(token: string) {
  return signed('session:' + token);
}
export async function session(tx: SqlExecutor, req: AdminRequest, write = false, _recent = false, lock = false) {
  const c = config();
  const token = cookie(req, c.cookie);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) fail(401, 'SESSION_EXPIRED');
  const principal = await staffPrincipalByHash(tx, c.appid, sha(token), lock);
  const row = (await tx.query<WebSession>(
    `SELECT session_id,staff_id,token_hash,csrf_hash,created_at_ms,last_activity_at_ms,
      absolute_expires_at_ms,reauth_at_ms FROM admin_web_sessions
     WHERE environment=$1 AND appid=$2 AND token_hash=$3` + (lock ? ' FOR UPDATE' : ''),
    [c.environment, c.appid, sha(token)],
  )).rows[0];
  if (!row) fail(401, 'SESSION_EXPIRED');
  const csrf = sessionCsrf(token);
  if (!equal(sha(csrf), row.csrf_hash)) fail(401, 'SESSION_EXPIRED');
  if (write) {
    origin(req);
    if (!equal(header(req, 'x-csrf-token'), csrf)) fail(403, 'CSRF_INVALID');
  }
  // Legacy recent-auth argument is accepted for API compatibility.
  // Writes still require a live authorized session, origin and CSRF validation.
  return { principal, row, csrf };
}
export function sessionView(row: WebSession, current = true) {
  return {
    sessionId: row.session_id,
    createdAt: new Date(Number(row.created_at_ms)).toISOString(),
    lastActivityAt: new Date(Number(row.last_activity_at_ms)).toISOString(),
    expiresAt: new Date(Number(row.absolute_expires_at_ms)).toISOString(),
    current,
  };
}
const shuttleMenu = [
  { key: 'routes', label: '线路管理', path: '/admin/routes' },
  { key: 'schedules', label: '班次管理', path: '/admin/schedules' },
  { key: 'batch-schedules', label: '批量排班', path: '/admin/batch-schedules' },
] as const;

export function meView(value: Awaited<ReturnType<typeof session>>) {
  const p = value.principal;
  return {
    environment: config().environment,
    localFixture: config().local,
    shuttleMenu: [
      ...(allowed(p, ['admin.catalog']) ? shuttleMenu : []),
      ...(partnerAccess(p) ? [{ key: 'partners', label: '代理返佣', path: '/admin/partners' }] : []),
    ],
    principal: {
      staffId: p.staff!.staffId, displayName: p.identity.name, role: p.role, grants: p.staff!.grants,
      authVersion: p.staff!.authVersion, permissionsVersion: p.staff!.permissionsVersion,
      reauthExpiresAt: value.row.reauth_at_ms ? new Date(Number(value.row.reauth_at_ms) + 300000).toISOString() : null,
    },
    session: sessionView(value.row),
    csrfToken: value.csrf,
  };
}
export async function invalidate(tx: SqlExecutor, id: string) {
  const c = config();
  await tx.query(
    `UPDATE admin_web_sessions SET revoked_at_ms=$4
     WHERE environment=$1 AND appid=$2 AND staff_id=$3 AND revoked_at_ms IS NULL`,
    [c.environment, c.appid, id, Date.now()],
  );
  await tx.query(
    `DELETE s FROM auth_sessions s JOIN admin_staff_identity_links l ON l.provider_subject_id=s.user_id
     WHERE l.environment=$1 AND l.appid=$2 AND l.staff_id=$3
       AND l.provider='WECHAT_AUTH_USER' AND s.role<>'USER'`, [c.environment, c.appid, id],
  );
}
export async function audit(tx: SqlExecutor, p: Principal, action: string, target: string, reason: string,
  before: number | null = null, after: number | null = null) {
  const c = config();
  await tx.query(
    `INSERT INTO admin_audit_events(environment,appid,event_id,actor_id,auth_source,action,target_id,
      before_version,after_version,reason,redacted_detail,created_at_ms)
     VALUES($1,$2,$3,$4,'WEB_STAFF',$5,$6,$7,$8,$9,'{}',$10)`,
    [c.environment, c.appid, randomUUID(), p.staff!.staffId, action, target, before, after, reason, Date.now()],
  );
}
