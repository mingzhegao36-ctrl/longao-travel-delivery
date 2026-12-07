import type { Principal } from './access.js';
import { basePermissions } from './access.js';
import type { SqlExecutor } from './database.service.js';
import type { StaffGrant } from './staff-types.js';
import { config, fail, object, text } from './admin-http.js';
import { delegableBusinessPermissions, isOwnerGrant } from './admin-hierarchy.js';

const office = new Set([...basePermissions.ADMIN, 'admin.accounts.manage', 'admin.orders.read', 'admin.orders.export',
  'admin.refunds.read', 'admin.content.edit', 'admin.content.publish', 'admin.assets.manage', 'admin.modules.operate',
  'admin.audit.read', 'admin.refunds.apply', 'admin.refunds.review', 'admin.refunds.execute',
  'admin.checkin.manage', 'station.checkin', 'admin.finance']);
export function grantsInput(input: unknown): StaffGrant[] {
  if (!Array.isArray(input) || input.length > 100) fail(400, 'INVALID_REQUEST');
  const seen = new Set<string>();
  return input.map(item => {
    const grant = object(item, ['role', 'permission', 'scope']);
    const scope = object(grant.scope, ['kind', 'id']);
    const role = text(grant.role);
    const permission = text(grant.permission, 1, 80);
    const kind = text(scope.kind);
    const id = text(scope.id, 1, 64);
    if (!['ADMIN', 'MERCHANT', 'DRIVER'].includes(role)
      || !['PLATFORM', 'MERCHANT', 'TRIP', 'STATION', 'SELF'].includes(kind)
      || !(role === 'ADMIN' ? office : new Set(basePermissions[role as 'MERCHANT' | 'DRIVER'])).has(permission)
      || (kind === 'PLATFORM' ? id !== '*' : id === '*')
      || (permission === 'admin.accounts.manage' && kind !== 'PLATFORM')) fail(403, 'SCOPE_DENIED');
    const result = { role, permission, scope: { kind, id } } as StaffGrant;
    const key = JSON.stringify(result);
    if (seen.has(key)) fail(400, 'INVALID_REQUEST');
    seen.add(key);
    return result;
  });
}
export function delegation(p: Principal) {
  let value: unknown;
  try { value = JSON.parse(process.env.ADMIN_DELEGABLE_GRANTS || '{}'); }
  catch { fail(503, 'DEPENDENCY_UNAVAILABLE'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(503, 'DEPENDENCY_UNAVAILABLE');
  const record = value as Record<string, unknown>;
  return Object.hasOwn(record, p.staff!.staffId) ? grantsInput(record[p.staff!.staffId]) : [];
}
export async function authorizeGrants(tx: SqlExecutor, p: Principal, target: string,
  previous: StaffGrant[], next: StaffGrant[]) {
  if (p.staff?.grants.some(isOwnerGrant)) {
    // A super administrator can remove legacy grants but can only issue the business permissions below.
    if (previous.some(isOwnerGrant) || next.some(grant => grant.role !== 'ADMIN'
      || !delegableBusinessPermissions.includes(grant.permission)
      || grant.scope.kind !== 'PLATFORM' || grant.scope.id !== '*')) {
      fail(403, 'SCOPE_DENIED');
    }
    return;
  }
  const allowed = delegation(p);
  const covered = (grant: StaffGrant) => allowed.some(limit => limit.role === grant.role
    && limit.permission === grant.permission && (limit.scope.kind === 'PLATFORM'
      || (limit.scope.kind === grant.scope.kind && limit.scope.id === grant.scope.id)));
  if ([...previous, ...next].some(grant => !covered(grant))) fail(403, 'SCOPE_DENIED');
  const c = config();
  for (const grant of next) {
    const { kind, id } = grant.scope;
    if (kind === 'SELF' && id !== target) fail(403, 'SCOPE_DENIED');
    if (kind === 'TRIP' || kind === 'STATION') {
      const found = (await tx.query(
        'SELECT id FROM cloud_catalog_items WHERE appid=$1 AND kind=$2 AND id=$3 FOR UPDATE',
        [c.appid, kind === 'TRIP' ? 'trips' : 'stations', id],
      )).rows[0];
      if (!found) fail(403, 'SCOPE_DENIED');
    }
    if (kind === 'MERCHANT') {
      const found = (await tx.query(
        `SELECT id FROM auth_users WHERE appid=$1 AND JSON_UNQUOTE(JSON_EXTRACT(identity,'$.merchantId'))=$2
         AND JSON_EXTRACT(identity,'$.merchantApproved')=true LIMIT 1 FOR UPDATE`, [c.appid, id],
      )).rows[0];
      if (!found) fail(403, 'SCOPE_DENIED');
    }
  }
}
