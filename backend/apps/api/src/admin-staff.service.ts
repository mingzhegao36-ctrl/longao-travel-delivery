import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService, type SqlExecutor } from './database.service.js';
import { config, equal, fail, header, object, sha, signed, text, uuid, version } from './admin-http.js';
import type { AdminRequest } from './admin-http.js';
import { audit, invalidate, session } from './admin-session.js';
import { requireStaffPermission } from './staff-permissions.js';
import { staffRecord, staffGrants } from './staff-store.js';
import { staffView } from './admin-staff-store.js';
import { authorizeGrants, grantsInput } from './admin-staff-policy.js';
import { OWNER_PERMISSION } from './admin-hierarchy.js';
import { control } from './admin-recovery-control.js';
import { writeActivationInvite } from './admin-invitation.js';
import type { Principal } from './access.js';
import type { StaffGrant } from './staff-types.js';

@Injectable()
export class AdminStaffService {
  constructor(private readonly db: DatabaseService) {}
  private async authorize(tx: SqlExecutor, req: AdminRequest, write = false) {
    const value = await session(tx, req, write, write, write);
    requireStaffPermission(value.principal, 'admin.accounts.manage');
    return value.principal;
  }
  async list(req: AdminRequest, input: unknown) {
    const query = object(input, [], ['limit', 'status', 'cursor']);
    const limit = query.limit === undefined ? 20 : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail(400, 'INVALID_REQUEST');
    const status = query.status === undefined ? '' : text(query.status);
    if (status && !['ACTIVE', 'INVITED', 'DISABLED'].includes(status)) fail(400, 'INVALID_REQUEST');
    const c = config();
    await this.authorize(this.db, req);
    let after = '';
    if (query.cursor !== undefined) {
      const parts = text(query.cursor, 1, 256).split('.');
      if (parts.length !== 2 || !equal(parts[1], signed('cursor:' + c.environment + c.appid + status + limit + parts[0]))) {
        fail(400, 'INVALID_REQUEST');
      }
      after = uuid(parts[0]);
    }
    const rows = (await this.db.query<{ staff_id: string }>(
      `SELECT staff_id FROM admin_staff_members WHERE environment=$1 AND appid=$2 AND staff_id>$3
       AND ($4='' OR status=$4) ORDER BY staff_id LIMIT $5`, [c.environment, c.appid, after, status, limit + 1],
    )).rows;
    const ids = rows.slice(0, limit);
    const last = ids.at(-1)?.staff_id;
    const items = [];
    for (const row of ids) items.push(await staffView(this.db, row.staff_id));
    // Recheck after reads so revocation during a long list does not return office data.
    await this.authorize(this.db, req);
    return { items, nextCursor: rows.length > limit && last
      ? last + '.' + signed('cursor:' + c.environment + c.appid + status + limit + last) : null };
  }
  async detail(req: AdminRequest, target: string) {
    uuid(target);
    await this.authorize(this.db, req);
    return staffView(this.db, target);
  }
  private async mutate(req: AdminRequest, action: string, target: string, payload: object, reason: string,
    operation: (tx: SqlExecutor, p: Principal) => Promise<unknown>) {
    const key = header(req, 'idempotency-key');
    if (!/^[A-Za-z0-9._-]{16,64}$/.test(key)) fail(400, 'INVALID_REQUEST');
    const c = config();
    const digest = sha(JSON.stringify(payload));
    // Check before acquiring the administrative lock; repeat inside the transaction.
    await this.authorize(this.db, req, true);
    return this.db.transaction(async tx => {
      await tx.query(
        'SELECT staff_id FROM admin_staff_members WHERE environment=$1 AND appid=$2 ORDER BY staff_id FOR UPDATE',
        [c.environment, c.appid],
      );
      const p = await this.authorize(tx, req, true);
      if (p.staff!.staffId === target) fail(422, 'SELF_CHANGE_FORBIDDEN');
      if (action === 'staff.permissions') {
        await authorizeGrants(tx, p, target, await staffGrants(tx, c.appid, target, true),
          (payload as { grants: StaffGrant[] }).grants);
      }
      const values = [c.environment, c.appid, p.staff!.staffId, action, target, key];
      const prior = (await tx.query<{ payload_hash: string; result: unknown }>(
        `SELECT payload_hash,result FROM admin_operation_results
         WHERE environment=$1 AND appid=$2 AND canonical_actor_id=$3 AND action=$4
         AND target_id=$5 AND request_key=$6 FOR UPDATE`, values,
      )).rows[0];
      if (prior) {
        if (prior.payload_hash !== digest) fail(409, 'IDEMPOTENCY_MISMATCH');
        return typeof prior.result === 'string' ? JSON.parse(prior.result) as unknown : prior.result;
      }
      const before = action === 'staff.create' ? null : await staffRecord(tx, c.appid, target, true);
      const result = await operation(tx, p);
      const after = result as { staffId: string; authVersion: number; permissionsVersion: number };
      const permissionChange = action === 'staff.permissions';
      await audit(tx, p, action, after.staffId, reason,
        before ? Number(permissionChange ? before.permissions_version : before.auth_version) : null,
        permissionChange ? after.permissionsVersion : after.authVersion);
      const now = Date.now();
      await tx.query(
        `INSERT INTO admin_operation_results(environment,appid,canonical_actor_id,action,target_id,request_key,
          operation_id,payload_hash,state,response_code,result,created_at_ms,updated_at_ms)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'SUCCEEDED',$9,$10,$11,$11)`,
        [...values, randomUUID(), digest, action === 'staff.create' ? 201 : 200, JSON.stringify(result), now],
      );
      return result;
    });
  }
  async create(req: AdminRequest, input: unknown) {
    const body = object(input, ['employeeCode', 'username', 'displayName', 'reason']);
    const code = text(body.employeeCode, 3, 32);
    const username = text(body.username, 3, 32);
    if (!/^[A-Za-z0-9._-]{3,32}$/.test(code) || !/^[a-z0-9._-]{3,32}$/.test(username)) fail(400, 'INVALID_REQUEST');
    const displayName = text(body.displayName, 1, 80);
    const reason = text(body.reason);
    return this.mutate(req, 'staff.create', code.toLowerCase(), { code, username, displayName, reason }, reason, async (tx, p) => {
      const c = config();
      const duplicate = (await tx.query(
        `SELECT staff_id FROM admin_staff_members WHERE environment=$1 AND appid=$2 AND LOWER(employee_code)=$3
         UNION ALL SELECT staff_id FROM admin_staff_credentials WHERE environment=$1 AND appid=$2 AND username=$4`,
        [c.environment, c.appid, code.toLowerCase(), username],
      )).rows.length;
      if (duplicate) fail(409, 'IDENTITY_CONFLICT');
      const id = randomUUID();
      const now = Date.now();
      await tx.query(
        `INSERT INTO admin_staff_members(environment,appid,staff_id,employee_code,display_name,status,
          created_by,created_at_ms,updated_at_ms) VALUES($1,$2,$3,$4,$5,'INVITED',$6,$7,$7)`,
        [c.environment, c.appid, id, code, displayName, p.staff!.staffId, now],
      );
      await tx.query(
        'INSERT INTO admin_staff_credentials(environment,appid,staff_id,username) VALUES($1,$2,$3,$4)',
        [c.environment, c.appid, id, username],
      );
      return staffView(tx, id);
    });
  }
  async status(req: AdminRequest, target: string, input: unknown, enabled: boolean) {
    uuid(target);
    const body = object(input, ['expectedAuthVersion', 'reason']);
    const expected = version(body.expectedAuthVersion);
    const reason = text(body.reason);
    return this.mutate(req, enabled ? 'staff.enable' : 'staff.disable', target, { expected, reason }, reason, async tx => {
      const c = config();
      const member = await staffRecord(tx, c.appid, target, true);
      if (Number(member.auth_version) !== expected) fail(409, 'VERSION_CONFLICT');
      // The distinct actor is an active platform account manager, so one always remains.
      const credential = (await tx.query<{ password_hash: Buffer | null }>(
        'SELECT password_hash FROM admin_staff_credentials WHERE environment=$1 AND appid=$2 AND staff_id=$3 FOR UPDATE',
        [c.environment, c.appid, target],
      )).rows[0];
      const status = !enabled ? 'DISABLED' : member.person_verified_at_ms !== null && credential?.password_hash
        ? 'ACTIVE' : 'INVITED';
      await tx.query(
        `UPDATE admin_staff_members SET status=$4,auth_version=auth_version+1,updated_at_ms=$5
         WHERE environment=$1 AND appid=$2 AND staff_id=$3`, [c.environment, c.appid, target, status, Date.now()],
      );
      await invalidate(tx, target);
      return staffView(tx, target);
    });
  }
  async invite(req: AdminRequest, target: string, input: unknown) {
    uuid(target);
    const body = object(input, ['expectedAuthVersion', 'tokenHash', 'reason']);
    const expected = version(body.expectedAuthVersion);
    const tokenHash = text(body.tokenHash, 64, 64);
    if (!/^[a-f0-9]{64}$/.test(tokenHash)) fail(400, 'INVALID_REQUEST');
    const reason = text(body.reason);
    return control(this.db, req, 'staff.activation-invitation', target, { expected, tokenHash, reason },
      OWNER_PERMISSION, async (tx, p) => {
        const member = await staffRecord(tx, config().appid, target, true);
        if (p.staff!.staffId === target) fail(422, 'SELF_CHANGE_FORBIDDEN');
        if (member.status !== 'INVITED' || Number(member.auth_version) !== expected) {
          fail(409, 'VERSION_CONFLICT');
        }
        const invitation = await writeActivationInvite(tx, target, {
          kind: 'STAFF_ADMIN',
          staffId: p.staff!.staffId,
          tokenHash,
        });
        return {
          requestId: invitation.requestId,
          staffId: target,
          state: 'READY',
          expiresAt: new Date(invitation.expiresAt).toISOString(),
        };
      });
  }
  async permissions(req: AdminRequest, target: string, input: unknown) {
    uuid(target);
    const body = object(input, ['expectedPermissionsVersion', 'grants', 'reason']);
    const expected = version(body.expectedPermissionsVersion);
    const grants = grantsInput(body.grants);
    const reason = text(body.reason);
    return this.mutate(req, 'staff.permissions', target, { expected, grants, reason }, reason, async (tx, p) => {
      const c = config();
      const member = await staffRecord(tx, c.appid, target, true);
      if (Number(member.permissions_version) !== expected) fail(409, 'VERSION_CONFLICT');
      await authorizeGrants(tx, p, target, await staffGrants(tx, c.appid, target, true), grants);
      await tx.query(
        `UPDATE admin_staff_grants SET active=0,revoked_at_ms=$4 WHERE environment=$1 AND appid=$2 AND staff_id=$3`,
        [c.environment, c.appid, target, Date.now()],
      );
      for (const grant of grants) {
        await tx.query(
          `INSERT INTO admin_staff_grants(environment,appid,grant_id,staff_id,role,permission_code,scope_kind,scope_id,
            active,granted_by,granted_at_ms) VALUES($1,$2,$3,$4,$5,$6,$7,$8,1,$9,$10)
           ON DUPLICATE KEY UPDATE active=1,revoked_at_ms=NULL,granted_by=$9,granted_at_ms=$10`,
          [c.environment, c.appid, randomUUID(), target, grant.role, grant.permission, grant.scope.kind,
            grant.scope.id, p.staff!.staffId, Date.now()],
        );
      }
      await tx.query(
        `UPDATE admin_staff_members SET auth_version=auth_version+1,permissions_version=permissions_version+1,updated_at_ms=$4
         WHERE environment=$1 AND appid=$2 AND staff_id=$3`, [c.environment, c.appid, target, Date.now()],
      );
      await invalidate(tx, target);
      return staffView(tx, target);
    });
  }
  async operation(req: AdminRequest, key: string, input: unknown) {
    const query = object(input, ['action', 'targetId']);
    const action = text(query.action, 1, 64);
    const target = text(query.targetId, 1, 96);
    if (!['staff.create', 'staff.permissions', 'staff.enable', 'staff.disable', 'staff.recovery', 'staff.activation-invitation',
      'recovery.approve', 'recovery.cancel', 'staff.identity-link'].includes(action)
      || !/^[A-Za-z0-9._-]{16,64}$/.test(key)) fail(400, 'INVALID_REQUEST');
    const p = (await session(this.db, req)).principal;
    const permission = action === 'staff.activation-invitation' ? OWNER_PERMISSION
      : action === 'recovery.approve' ? 'admin.accounts.recover' : 'admin.accounts.manage';
    requireStaffPermission(p, permission);
    const c = config();
    const row = (await this.db.query<{ operation_id: string; state: string; response_code: number; result: unknown }>(
      `SELECT operation_id,state,response_code,result FROM admin_operation_results
       WHERE environment=$1 AND appid=$2 AND canonical_actor_id=$3 AND action=$4 AND target_id=$5 AND request_key=$6`,
      [c.environment, c.appid, p.staff!.staffId, action, target, key],
    )).rows[0];
    if (!row) fail(404, 'RESOURCE_NOT_FOUND');
    const result = typeof row.result === 'string' ? JSON.parse(row.result) as { grants: StaffGrant[] }
      : row.result as { grants: StaffGrant[] };
    if (action === 'staff.permissions') {
      await authorizeGrants(this.db, p, target, await staffGrants(this.db, c.appid, target), result.grants);
    }
    return { operationId: row.operation_id, state: row.state, responseCode: row.response_code,
      result };
  }
}
