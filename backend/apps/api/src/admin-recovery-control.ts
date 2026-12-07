import { randomUUID } from 'node:crypto';
import type { DatabaseService, SqlExecutor } from './database.service.js';
import type { Principal } from './access.js';
import { config, fail, header, sha } from './admin-http.js';
import type { AdminRequest } from './admin-http.js';
import { session, audit } from './admin-session.js';
import { requireStaffPermission } from './staff-permissions.js';
import { locks } from './admin-recovery-store.js';

export async function recoveryActor(tx: SqlExecutor, req: AdminRequest, permission: string, write = false) {
  const value = await session(tx, req, write, write, write);
  requireStaffPermission(value.principal, permission);
  return value.principal;
}
export async function control(db: DatabaseService, req: AdminRequest, action: string, target: string,
  payload: object, permission: string, work: (tx: SqlExecutor, p: Principal) => Promise<unknown>) {
  const c = config();
  const key = header(req, 'idempotency-key');
  if (!/^[A-Za-z0-9._-]{16,64}$/.test(key)) fail(400, 'INVALID_REQUEST');
  await recoveryActor(db, req, permission, true);
  return db.transaction(async tx => {
    await locks(tx);
    const p = await recoveryActor(tx, req, permission, true);
    const values = [c.environment, c.appid, p.staff!.staffId, action, target, key];
    const digest = sha(JSON.stringify(payload));
    const row = (await tx.query<{ payload_hash: string; result: unknown }>(
      `SELECT payload_hash,result FROM admin_operation_results WHERE environment=$1 AND appid=$2 AND canonical_actor_id=$3
       AND action=$4 AND target_id=$5 AND request_key=$6 FOR UPDATE`, values,
    )).rows[0];
    if (row) {
      if (row.payload_hash !== digest) fail(409, 'IDEMPOTENCY_MISMATCH');
      return typeof row.result === 'string' ? JSON.parse(row.result) as unknown : row.result;
    }
    const result = await work(tx, p);
    await audit(tx, p, action, target, (payload as { reason?: string }).reason || '员工身份流程');
    await tx.query(
      `INSERT INTO admin_operation_results(environment,appid,canonical_actor_id,action,target_id,request_key,
       operation_id,payload_hash,state,response_code,result,created_at_ms,updated_at_ms)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'SUCCEEDED',$11,$9,$10,$10)`,
      [...values, randomUUID(), digest, JSON.stringify(result), Date.now(), action === 'staff.recovery' ? 201 : 200],
    );
    return result;
  });
}
