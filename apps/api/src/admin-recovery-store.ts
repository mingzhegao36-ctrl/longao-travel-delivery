import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from './database.service.js';
import { config, fail, randomToken, sha } from './admin-http.js';
import type { AdminRecoveryDelivery, RecoveryChannel } from './admin-recovery-delivery.js';

export interface RecoveryRow {
  request_id: string;
  staff_id: string;
  requested_by: string;
  purpose: 'ACTIVATE' | 'RESET' | 'REPLACE_CHANNEL';
  state: string;
  channel_id: string | null;
  expected_auth_version: number;
  expires_at_ms: number;
  proof_digest: string | null;
}
export const openStates = ['REQUESTED', 'OWNER_VERIFIED', 'APPROVED', 'READY'];
export async function locks(tx: SqlExecutor) {
  const c = config();
  await tx.query('SELECT staff_id FROM admin_staff_members WHERE environment=$1 AND appid=$2 ORDER BY staff_id FOR UPDATE',
    [c.environment, c.appid]);
}
export async function recovery(tx: SqlExecutor, id: string, lock = false) {
  const c = config();
  const row = (await tx.query<RecoveryRow>(
    'SELECT * FROM admin_recovery_requests WHERE environment=$1 AND appid=$2 AND request_id=$3'
    + (lock ? ' FOR UPDATE' : ''), [c.environment, c.appid, id],
  )).rows[0];
  if (!row) fail(404, 'RESOURCE_NOT_FOUND');
  return row;
}
export function recoveryView(row: RecoveryRow) {
  return { requestId: row.request_id, staffId: row.staff_id,
    state: openStates.includes(row.state) && Number(row.expires_at_ms) <= Date.now() ? 'EXPIRED' : row.state,
    expiresAt: new Date(Number(row.expires_at_ms)).toISOString() };
}
export async function channelById(tx: SqlExecutor, row: RecoveryRow) {
  const c = config();
  const channel = (await tx.query<RecoveryChannel>(
    `SELECT * FROM admin_recovery_channels WHERE environment=$1 AND appid=$2 AND staff_id=$3 AND channel_id=$4 FOR UPDATE`,
    [c.environment, c.appid, row.staff_id, row.channel_id],
  )).rows[0];
  if (!channel || channel.status !== (row.purpose === 'REPLACE_CHANNEL' ? 'PENDING' : 'VERIFIED')) {
    fail(422, 'RECOVERY_CHANNEL_UNAVAILABLE');
  }
  return channel;
}
export async function cancelOpen(tx: SqlExecutor, staffId: string) {
  const c = config();
  await tx.query(
    `UPDATE admin_auth_challenges SET state='CANCELLED' WHERE environment=$1 AND appid=$2 AND staff_id=$3 AND state='ISSUED'`,
    [c.environment, c.appid, staffId],
  );
  await tx.query(
    `UPDATE admin_recovery_requests SET state='CANCELLED',closed_at_ms=$4 WHERE environment=$1 AND appid=$2 AND staff_id=$3
     AND state IN ('REQUESTED','OWNER_VERIFIED','APPROVED','READY')`, [c.environment, c.appid, staffId, Date.now()],
  );
}
export async function issue(tx: SqlExecutor, row: RecoveryRow, channel: RecoveryChannel, delivery: AdminRecoveryDelivery) {
  await delivery.channel(channel, row.purpose);
  const c = config();
  const token = randomToken();
  const now = Date.now();
  await tx.query(
    `INSERT INTO admin_auth_challenges(environment,appid,challenge_id,request_id,staff_id,token_hash,purpose,
      state,expires_at_ms,created_at_ms) VALUES($1,$2,$3,$4,$5,$6,$7,'ISSUED',$8,$9)`,
    [c.environment, c.appid, randomUUID(), row.request_id, row.staff_id, sha(token), row.purpose,
      Math.min(now + 900000, Number(row.expires_at_ms)), now],
  );
  // Local exclusive file write only; a rolled-back SQL transaction leaves any delivered token unusable.
  await delivery.deliver(channel, row.request_id, 'credential', token);
  await tx.query(
    `UPDATE admin_recovery_requests SET state='READY' WHERE environment=$1 AND appid=$2 AND request_id=$3`,
    [c.environment, c.appid, row.request_id],
  );
  row.state = 'READY';
}
