import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from './database.service.js';
import { config, fail, sha } from './admin-http.js';
import type { OwnerProof } from './admin-recovery-delivery.js';

interface ProofRow {
  operation_id: string;
  state: string;
  result: unknown;
}
export async function confirmedProof(tx: SqlExecutor, reference: string, staffId: string, subjectId: string) {
  const c = config();
  return (await tx.query<ProofRow>(
    `SELECT operation_id,state,result FROM admin_operation_results WHERE environment=$1 AND appid=$2
     AND canonical_actor_id=$3 AND action='identity.owner-proof' AND target_id=$4 AND request_key=$5 FOR UPDATE`,
    [c.environment, c.appid, staffId, subjectId, reference],
  )).rows[0];
}
export async function recordProof(tx: SqlExecutor, proof: OwnerProof, authVersion: number) {
  const c = config();
  if (await confirmedProof(tx, proof.reference, proof.staffId, proof.subjectId)) fail(409, 'IDENTITY_CONFLICT');
  await tx.query(
    `INSERT INTO admin_operation_results(environment,appid,operation_id,canonical_actor_id,action,target_id,request_key,
     payload_hash,state,result,created_at_ms,updated_at_ms)
     VALUES($1,$2,$3,$4,'identity.owner-proof',$5,$6,$7,'IN_PROGRESS',$8,$9,$9)`,
    [c.environment, c.appid, randomUUID(), proof.staffId, proof.subjectId, proof.reference, sha(JSON.stringify(proof)),
      JSON.stringify({ authVersion, expiresAt: Math.min(proof.expiresAt, Date.now() + 900000) }), Date.now()],
  );
}
export async function consumeProof(tx: SqlExecutor, reference: string, staffId: string, subjectId: string, authVersion: number) {
  const c = config();
  const row = await confirmedProof(tx, reference, staffId, subjectId);
  if (!row || row.state !== 'IN_PROGRESS') fail(422, 'OWNER_PROOF_REQUIRED');
  const proof = (typeof row.result === 'string' ? JSON.parse(row.result) : row.result) as {
    authVersion: number;
    expiresAt: number;
  };
  if (proof.authVersion !== authVersion || !(proof.expiresAt > Date.now())) fail(422, 'OWNER_PROOF_REQUIRED');
  await tx.query(
    `UPDATE admin_operation_results SET state='SUCCEEDED',updated_at_ms=$4
     WHERE environment=$1 AND appid=$2 AND operation_id=$3`, [c.environment, c.appid, row.operation_id, Date.now()],
  );
}
