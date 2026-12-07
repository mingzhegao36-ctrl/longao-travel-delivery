import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from './database.service.js';
import { config, equal, fail, sha, signed, uuid } from './admin-http.js';
import { currentOwnerId, OWNER_GRANT_ID, OWNER_PERMISSION, ownerBusinessPermissions } from './admin-hierarchy.js';
import { cancelOpen, locks, type RecoveryRow } from './admin-recovery-store.js';
import { staffRecord } from './staff-store.js';

const consoleIssuer = 'owner.bootstrap';
const resetIssuer = 'owner.recovery';
const inviteLifetime = 15 * 60 * 1000;
const migration = 'migration.first-staff-invite';
const ownerUsername = 'longao_admin';
const inviteKey = 'first-staff-invite-longao_admin-v1';

type Issuer = { kind: 'PROJECT_OWNER'; tokenHash: string }
  | { kind: 'STAFF_ADMIN'; staffId: string; tokenHash: string };

export interface ActivationChallenge {
  challenge_id: string;
  request_id: string;
  staff_id: string;
  purpose: string;
  state: string;
  expires_at_ms: number;
  created_at_ms: number;
}

function proof(row: RecoveryRow, challenge: ActivationChallenge, tokenHash: string, issuerVersion: number) {
  const c = config();
  return signed(JSON.stringify([
    'longao.staff.first-password.v1', c.environment, c.appid, row.requested_by, issuerVersion,
    row.staff_id, Number(row.expected_auth_version), row.purpose, row.request_id,
    challenge.challenge_id, tokenHash, Number(challenge.created_at_ms), Number(row.expires_at_ms),
  ]));
}

// The pre-existing migration committed both its operation receipt and an append-only audit event.
// Match their shared ID and staff target. A similarly named staff account cannot become the owner.
async function pendingActivation(tx: SqlExecutor, staffId: string) {
  const c = config();
  const { rows: [candidate] } = await tx.query<{ username: string; created_by: string }>(
    `SELECT c.username,m.created_by
     FROM admin_staff_members m
     JOIN admin_staff_credentials c USING(environment,appid,staff_id)
     WHERE m.environment=$1 AND m.appid=$2 AND m.staff_id=$3
       AND m.status='INVITED' AND m.management_mode='STAFF_MANAGED'
       AND m.person_verified_at_ms IS NULL AND c.password_hash IS NULL AND c.salt IS NULL
       AND c.password_changed_at_ms IS NULL AND c.algorithm='SCRYPT'
       AND c.scrypt_n=65536 AND c.scrypt_r=8 AND c.scrypt_p=2 FOR UPDATE`,
    [c.environment, c.appid, staffId],
  );
  if (!candidate) fail(409, 'VERSION_CONFLICT');
  return candidate;
}

export async function verifyIssuer(tx: SqlExecutor, staffId: string, issuer: string) {
  const c = config();
  const candidate = await pendingActivation(tx, staffId);
  const ownerId = await currentOwnerId(tx, c.appid);
  if (issuer !== consoleIssuer) {
    if (ownerId !== issuer || issuer === staffId || candidate.username === ownerUsername
      || candidate.created_by === migration) fail(403, 'PERMISSION_DENIED');
    const owner = await staffRecord(tx, c.appid, issuer, true);
    if (owner.status !== 'ACTIVE') fail(403, 'PERMISSION_DENIED');
    return Number(owner.auth_version);
  }
  if (ownerId || candidate.username !== ownerUsername || candidate.created_by !== migration) {
    fail(409, 'OWNER_BOOTSTRAP_UNAVAILABLE');
  }
  const receiptDigest = sha(JSON.stringify({
    environment: c.environment, appid: c.appid, username: ownerUsername, status: 'INVITED',
  }));
  const { rows } = await tx.query(
    `SELECT o.operation_id FROM admin_operation_results o
     JOIN admin_audit_events a ON a.environment=o.environment AND a.appid=o.appid
       AND a.event_id=o.operation_id AND a.action=o.action AND a.actor_id=o.canonical_actor_id
     JOIN admin_staff_members m ON m.environment=o.environment AND m.appid=o.appid AND m.staff_id=a.target_id
     WHERE o.environment=$1 AND o.appid=$2 AND o.canonical_actor_id=$3 AND o.action='bootstrap.staff.invite'
       AND o.target_id=$4 AND o.request_key=$5 AND o.state='SUCCEEDED' AND o.response_code=201
       AND o.payload_hash=$7 AND a.auth_source='MIGRATION' AND a.target_id=$6
       AND a.before_version IS NULL AND a.after_version=1
       AND m.employee_code=$4 AND m.auth_version=1 AND m.permissions_version=1
       AND JSON_UNQUOTE(JSON_EXTRACT(a.redacted_detail,'$.requestKey'))=$5
       AND JSON_UNQUOTE(JSON_EXTRACT(o.result,'$.staffId'))=$6
       AND JSON_UNQUOTE(JSON_EXTRACT(o.result,'$.username'))=$4
       AND JSON_UNQUOTE(JSON_EXTRACT(o.result,'$.status'))='INVITED'
       AND NOT EXISTS (SELECT 1 FROM admin_staff_grants g
         WHERE g.environment=o.environment AND g.appid=o.appid AND (g.staff_id=$6 OR g.grant_id=$8))`,
    [c.environment, c.appid, migration, ownerUsername, inviteKey, staffId, receiptDigest, OWNER_GRANT_ID],
  );
  if (rows.length !== 1) fail(409, 'OWNER_BOOTSTRAP_UNAVAILABLE');
  return 0;
}

async function verifyResetOwner(tx: SqlExecutor, staffId: string) {
  const c = config();
  if (await currentOwnerId(tx, c.appid, true) !== staffId) fail(403, 'PERMISSION_DENIED');
  const member = await staffRecord(tx, c.appid, staffId, true);
  if (member.status !== 'ACTIVE' || member.person_verified_at_ms === null) fail(409, 'VERSION_CONFLICT');
  const credential = (await tx.query<{ username: string; password_changed_at_ms: number | null }>(
    `SELECT username,password_changed_at_ms FROM admin_staff_credentials
     WHERE environment=$1 AND appid=$2 AND staff_id=$3 AND password_hash IS NOT NULL FOR UPDATE`,
    [c.environment, c.appid, staffId],
  )).rows[0];
  if (credential?.username !== ownerUsername || !credential.password_changed_at_ms) fail(403, 'PERMISSION_DENIED');
  return { version: Number(member.auth_version), changedAt: Number(credential.password_changed_at_ms) };
}

// Callers own the transaction. Only an authenticated owner endpoint or the project owner's
// cloud console may call this function. The recipient retains the random secret on their device.
export async function writeActivationInvite(tx: SqlExecutor, staffId: string, issuer: Issuer) {
  uuid(staffId);
  if (!/^[a-f0-9]{64}$/.test(issuer.tokenHash)) fail(400, 'INVALID_REQUEST');
  const actor = issuer.kind === 'PROJECT_OWNER' ? consoleIssuer : uuid(issuer.staffId);
  await locks(tx);
  const version = await verifyIssuer(tx, staffId, actor);
  return writePair(tx, staffId, actor, 'ACTIVATE', issuer.tokenHash, version);
}

export async function writeOwnerReset(tx: SqlExecutor, staffId: string, tokenHash: string, issuedAt: number) {
  await locks(tx);
  if (!/^[a-f0-9]{64}$/.test(tokenHash) || !Number.isSafeInteger(issuedAt)) fail(400, 'INVALID_REQUEST');
  const owner = await verifyResetOwner(tx, staffId);
  if (issuedAt < owner.changedAt) fail(409, 'VERSION_CONFLICT');
  return writePair(tx, staffId, resetIssuer, 'RESET', tokenHash, owner.version);
}

async function writePair(tx: SqlExecutor, staffId: string, actor: string, purpose: 'ACTIVATE' | 'RESET',
  tokenHash: string, version: number) {
  const c = config();
  const member = await staffRecord(tx, c.appid, staffId);
  const now = Date.now();
  const requestId = randomUUID();
  const challengeId = randomUUID();
  const expiresAt = now + inviteLifetime;
  const { rows: duplicates } = await tx.query(
    `SELECT challenge_id FROM admin_auth_challenges WHERE environment=$1 AND appid=$2 AND token_hash=$3 FOR UPDATE`,
    [c.environment, c.appid, tokenHash],
  );
  if (duplicates.length) fail(409, 'ACTIVATION_KEY_REUSED');
  const row: RecoveryRow = {
    request_id: requestId, staff_id: staffId, requested_by: actor, purpose,
    state: 'READY', channel_id: null, expected_auth_version: Number(member.auth_version),
    expires_at_ms: expiresAt, proof_digest: null,
  };
  const challenge: ActivationChallenge = {
    challenge_id: challengeId, request_id: requestId, staff_id: staffId, purpose,
    state: 'ISSUED', expires_at_ms: expiresAt, created_at_ms: now,
  };
  await cancelOpen(tx, staffId);
  await tx.query(
    `INSERT INTO admin_recovery_requests(environment,appid,request_id,staff_id,requested_by,purpose,state,
       expected_auth_version,expires_at_ms,created_at_ms,proof_digest)
     VALUES($1,$2,$3,$4,$5,$10,'READY',$6,$7,$8,$9)`,
    [c.environment, c.appid, requestId, staffId, actor, row.expected_auth_version, expiresAt, now,
      proof(row, challenge, tokenHash, version), purpose],
  );
  await tx.query(
    `INSERT INTO admin_auth_challenges(environment,appid,challenge_id,request_id,staff_id,token_hash,
       purpose,state,expires_at_ms,created_at_ms)
     VALUES($1,$2,$3,$4,$5,$6,$9,'ISSUED',$7,$8)`,
    [c.environment, c.appid, challengeId, requestId, staffId, tokenHash, expiresAt, now, purpose],
  );
  await tx.query(
    `INSERT INTO admin_audit_events(environment,appid,event_id,actor_id,auth_source,action,target_id,
       before_version,after_version,reason,redacted_detail,created_at_ms)
     VALUES($1,$2,$3,$4,$5,$10,$6,$7,$7,$11,$8,$9)`,
    [c.environment, c.appid, randomUUID(), actor, actor === consoleIssuer || purpose === 'RESET' ? 'MIGRATION' : 'WEB_STAFF',
      staffId, row.expected_auth_version, JSON.stringify({ requestId }), now,
      purpose === 'RESET' ? 'auth.owner.reset.issue' : 'auth.activation-invite.issue',
      purpose === 'RESET' ? '项目所有者批准首管恢复' : '授权本人首次设密'],
  );
  return { requestId, expiresAt };
}

export async function applyPairedCredential(tx: SqlExecutor, row: RecoveryRow, challenge: ActivationChallenge,
  tokenHash: string) {
  const issuedAt = Number(challenge.created_at_ms);
  const expiresAt = Number(row.expires_at_ms);
  const now = Date.now();
  const reset = row.purpose === 'RESET' && row.requested_by === resetIssuer;
  if ((!reset && row.purpose !== 'ACTIVATE') || row.channel_id !== null || !row.proof_digest
    || Number(challenge.expires_at_ms) !== expiresAt || expiresAt - issuedAt !== inviteLifetime
    || issuedAt > now || expiresAt <= now) fail(422, 'OWNER_PROOF_REQUIRED');
  const issuerVersion = reset ? (await verifyResetOwner(tx, row.staff_id)).version
    : await verifyIssuer(tx, row.staff_id, row.requested_by);
  if (!equal(row.proof_digest, proof(row, challenge, tokenHash, issuerVersion))) fail(422, 'OWNER_PROOF_REQUIRED');
  if (row.requested_by !== consoleIssuer) return;
  const c = config();
  for (const permission of [OWNER_PERMISSION, ...ownerBusinessPermissions]) {
    await tx.query(
      `INSERT INTO admin_staff_grants(environment,appid,grant_id,staff_id,role,permission_code,
         scope_kind,scope_id,active,granted_by,granted_at_ms)
       VALUES($1,$2,$3,$4,'ADMIN',$5,'PLATFORM','*',1,$6,$7)`,
      [c.environment, c.appid, permission === OWNER_PERMISSION ? OWNER_GRANT_ID : randomUUID(),
        row.staff_id, permission, consoleIssuer, now],
    );
  }
  await tx.query(
    `UPDATE admin_staff_members SET permissions_version=permissions_version+1
     WHERE environment=$1 AND appid=$2 AND staff_id=$3`,
    [c.environment, c.appid, row.staff_id],
  );
  await tx.query(
    `INSERT INTO admin_audit_events(environment,appid,event_id,actor_id,auth_source,action,target_id,
       before_version,after_version,reason,redacted_detail,created_at_ms)
     VALUES($1,$2,$3,$4,'SYSTEM','auth.owner.activate',$5,1,2,'项目所有者首次激活',$6,$7)`,
    [c.environment, c.appid, randomUUID(), consoleIssuer, row.staff_id, JSON.stringify({ requestId: row.request_id }), now],
  );
}

export async function requireLegacyActivationTarget(tx: SqlExecutor, staffId: string) {
  const c = config();
  const { rows } = await tx.query(
    `SELECT m.staff_id FROM admin_staff_members m JOIN admin_staff_credentials c USING(environment,appid,staff_id)
     WHERE m.environment=$1 AND m.appid=$2 AND m.staff_id=$3 AND (m.created_by=$4 OR c.username=$5)`,
    [c.environment, c.appid, staffId, migration, ownerUsername],
  );
  if (rows.length) fail(422, 'OWNER_PROOF_REQUIRED');
}
