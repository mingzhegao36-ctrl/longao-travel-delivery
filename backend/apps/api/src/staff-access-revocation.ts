import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { Principal } from './access.js';
import type { DatabaseService, SqlExecutor } from './database.service.js';
import { refreshStaffPrincipal } from './staff-identity.js';
import { requireStaffPermission, staffEnvironment } from './staff-permissions.js';
import { staffRecord } from './staff-store.js';

interface Revocation {
  requestKey: string;
  expectedVersion: number;
  reason: string;
  disable?: boolean;
  grantIds?: string[];
}
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

async function invalidateSessions(tx: SqlExecutor, environment: string, appid: string, id: string, now: number) {
  await tx.query(
    `UPDATE admin_web_sessions SET revoked_at_ms=$4
     WHERE environment=$1 AND appid=$2 AND staff_id=$3 AND revoked_at_ms IS NULL`,
    [environment, appid, id, now],
  );
  // Customer sessions remain usable; no auth_users JSON or historical business IDs are rewritten.
  await tx.query(
    `DELETE s FROM auth_sessions s JOIN admin_staff_identity_links l ON l.provider_subject_id=s.user_id
     WHERE l.environment=$1 AND l.appid=$2 AND l.staff_id=$3
       AND l.provider='WECHAT_AUTH_USER' AND s.role<>'USER'`, [environment, appid, id],
  );
}

// Internal transaction primitive. D02 adds authenticated HTTP, recent-auth and CSRF gates.
// This primitive only removes access; it cannot create/activate staff or grant new privileges.
export async function revokeStaffAccess(
  db: DatabaseService, appid: string, principal: Principal, target: string, input: Revocation,
) {
  const environment = staffEnvironment(appid);
  if (!uuid.test(target) || !input || !/^[A-Za-z0-9_-]{16,64}$/.test(input.requestKey)
    || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1
    || typeof input.reason !== 'string' || input.reason.trim().length < 2 || input.reason.length > 300
    || (input.disable !== undefined && typeof input.disable !== 'boolean')
    || (!input.disable && (!Array.isArray(input.grantIds) || !input.grantIds.length))
    || (input.grantIds !== undefined && (!Array.isArray(input.grantIds)
      || input.grantIds.length > 100 || input.grantIds.some(id => typeof id !== 'string' || !uuid.test(id))))) {
    throw new BadRequestException('停用或撤权参数无效');
  }
  const ids = [...new Set(input.grantIds || [])].sort();
  const action = input.disable ? 'staff.disable' : 'staff.revoke';
  const payloadHash = createHash('sha256').update(JSON.stringify({
    action, target, version: input.expectedVersion, reason: input.reason.trim(), ids,
  })).digest('hex');
  return db.transaction(async tx => {
    // Administrative changes are rare. Lock members in a stable order, before sessions/grants.
    await tx.query(
      `SELECT staff_id FROM admin_staff_members WHERE environment=$1 AND appid=$2
       ORDER BY staff_id FOR UPDATE`, [environment, appid],
    );
    const p = await refreshStaffPrincipal(tx, appid, principal, true);
    if (!p.staff || p.role !== 'ADMIN' || p.staff.staffId === target) {
      throw new ForbiddenException('须由另一名有效账号管理员停用或撤权');
    }
    requireStaffPermission(p, 'admin.accounts.manage');
    // The authenticated, distinct administrator remains active; the last administrator cannot disable itself.
    const actor = p.staff.canonicalActorId;
    const member = await staffRecord(tx, appid, target, true);
    const prior = (await tx.query<{ payload_hash: string; result: unknown }>(
      `SELECT payload_hash,result FROM admin_operation_results
       WHERE environment=$1 AND appid=$2 AND canonical_actor_id=$3 AND action=$4
         AND target_id=$5 AND request_key=$6 FOR UPDATE`,
      [environment, appid, actor, action, target, input.requestKey],
    )).rows[0];
    if (prior) {
      if (prior.payload_hash !== payloadHash) throw new ConflictException('同一请求键不能用于不同操作');
      return typeof prior.result === 'string' ? JSON.parse(prior.result) as unknown : prior.result;
    }
    if (Number(member.permissions_version) !== input.expectedVersion) throw new ConflictException('员工权限版本已变化');
    const now = Date.now();
    if (!input.disable) {
      for (const id of ids) {
        const grant = (await tx.query<{ grant_id: string }>(
          `SELECT grant_id FROM admin_staff_grants
           WHERE environment=$1 AND appid=$2 AND staff_id=$3 AND grant_id=$4 AND active=1 FOR UPDATE`,
          [environment, appid, target, id],
        )).rows[0];
        if (!grant) throw new ConflictException('授权已撤销或不属于该员工');
        await tx.query(
          `UPDATE admin_staff_grants SET active=0,revoked_at_ms=$5
           WHERE environment=$1 AND appid=$2 AND staff_id=$3 AND grant_id=$4`,
          [environment, appid, target, id, now],
        );
      }
    }
    await tx.query(
      `UPDATE admin_staff_members SET status=$4,auth_version=auth_version+1,
       permissions_version=permissions_version+1,updated_at_ms=$5
       WHERE environment=$1 AND appid=$2 AND staff_id=$3`,
      [environment, appid, target, input.disable ? 'DISABLED' : member.status, now],
    );
    await invalidateSessions(tx, environment, appid, target, now);
    const result = {
      staffId: target, status: input.disable ? 'DISABLED' : member.status,
      authVersion: Number(member.auth_version) + 1, permissionsVersion: input.expectedVersion + 1,
    };
    await tx.query(
      `INSERT INTO admin_audit_events(environment,appid,event_id,actor_id,auth_source,action,target_id,
       before_version,after_version,reason,redacted_detail,created_at_ms)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [environment, appid, randomUUID(), actor, p.staff.source, action, target,
        input.expectedVersion, result.permissionsVersion, input.reason.trim(), JSON.stringify({ grantIds: ids }), now],
    );
    await tx.query(
      `INSERT INTO admin_operation_results(environment,appid,operation_id,canonical_actor_id,action,target_id,
       request_key,payload_hash,state,response_code,result,created_at_ms,updated_at_ms)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'SUCCEEDED',200,$9,$10,$10)`,
      [environment, appid, randomUUID(), actor, action, target, input.requestKey, payloadHash, JSON.stringify(result), now],
    );
    return result;
  });
}
