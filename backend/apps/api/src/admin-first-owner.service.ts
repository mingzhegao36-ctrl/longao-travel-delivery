import { HttpException, Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { config, sha } from './admin-http.js';
import { writeActivationInvite, writeOwnerReset } from './admin-invitation.js';
import { locks } from './admin-recovery-store.js';
import { DatabaseService } from './database.service.js';

const windowMs = 30 * 60 * 1000;
const actor = 'owner.bootstrap';
type ApprovalPurpose = 'activate' | 'reset';
const username = 'longao_admin';

interface Scope {
  environment: string;
  appid: string;
  origins: string[];
}

export function readOwnerApproval(value: string, scope: Scope, now: number, purpose: ApprovalPurpose = 'activate') {
  const fields = value.split('|');
  const [version, origin, environment, appid, login, timestamp, tokenHash] = fields;
  const issuedAt = Number(timestamp);
  if (fields.length !== 7 || version !== (purpose === 'reset' ? 'v1-reset' : 'v1') || !scope.origins.includes(origin)
    || environment !== scope.environment || appid !== scope.appid || login !== username
    || !/^\d{13}$/.test(timestamp) || issuedAt > now || now >= issuedAt + windowMs
    || !/^[a-f0-9]{64}$/.test(tokenHash)) return null;
  return { issuedAt, tokenHash, bindingHash: sha(value) };
}

// Only the deployment control plane supplies the approval. HTTP clients can generate a
// public pairing code, but cannot submit a deployment approval or issue the owner grant.
export async function issueConfiguredOwnerApproval(db: DatabaseService, value: string, purpose: ApprovalPurpose = 'activate') {
  const scope = config();
  const approval = readOwnerApproval(value, scope, Date.now(), purpose);
  if (!approval) return 'INVALID_OR_EXPIRED';
  const action = purpose === 'reset' ? 'auth.owner.reset-approval' : 'auth.owner.release-approval';
  const args = [scope.environment, scope.appid, actor, action, username];
  return db.transaction(async tx => {
    await locks(tx);
    const latest = (await tx.query<{ request_key: string; payload_hash: string }>(
      `SELECT request_key,payload_hash FROM admin_operation_results
       WHERE environment=$1 AND appid=$2 AND canonical_actor_id=$3 AND action=$4 AND target_id=$5
       ORDER BY request_key DESC LIMIT 1 FOR UPDATE`, args,
    )).rows[0];
    if (latest && Number(latest.request_key) >= approval.issuedAt) {
      return latest.payload_hash === approval.bindingHash ? 'ALREADY_REGISTERED' : 'SUPERSEDED';
    }
    const member = (await tx.query<{ staff_id: string; status: string }>(
      `SELECT m.staff_id,m.status FROM admin_staff_credentials c
       JOIN admin_staff_members m USING(environment,appid,staff_id)
       WHERE c.environment=$1 AND c.appid=$2 AND c.username=$3 FOR UPDATE`,
      [scope.environment, scope.appid, username],
    )).rows[0];
    if (!member || member.status !== (purpose === 'reset' ? 'ACTIVE' : 'INVITED')) return 'ACCOUNT_UNAVAILABLE';
    if (!readOwnerApproval(value, scope, Date.now(), purpose)) return 'INVALID_OR_EXPIRED';
    const receipt = purpose === 'reset'
      ? await writeOwnerReset(tx, member.staff_id, approval.tokenHash, approval.issuedAt)
      : await writeActivationInvite(tx, member.staff_id, { kind: 'PROJECT_OWNER', tokenHash: approval.tokenHash });
    const now = Date.now();
    await tx.query(
      `INSERT INTO admin_operation_results(environment,appid,canonical_actor_id,action,target_id,
         request_key,operation_id,payload_hash,state,response_code,result,created_at_ms,updated_at_ms)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'SUCCEEDED',201,$9,$10,$10)`,
      [...args, String(approval.issuedAt), randomUUID(), approval.bindingHash, JSON.stringify(receipt), now],
    );
    return 'REGISTERED';
  });
}

@Injectable()
export class AdminFirstOwnerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AdminFirstOwnerService.name);
  private readonly timers = new Map<ApprovalPurpose, NodeJS.Timeout>();
  private stopped = false;

  constructor(private readonly db: DatabaseService) {}

  onApplicationBootstrap() {
    const approval = process.env.ADMIN_FIRST_OWNER_APPROVAL;
    const reset = process.env.ADMIN_OWNER_RESET_APPROVAL;
    if (approval) void this.register(approval, Date.now() + windowMs, 'activate');
    if (reset) void this.register(reset, Date.now() + windowMs, 'reset');
  }

  private async register(approval: string, retryUntil: number, purpose: ApprovalPurpose) {
    try {
      const outcome = await issueConfiguredOwnerApproval(this.db, approval, purpose);
      this.logger.log(outcome);
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : 503;
      this.logger.warn(status >= 500 ? 'REGISTRATION_DEPENDENCY_UNAVAILABLE' : 'REGISTRATION_DENIED');
      if (!this.stopped && status >= 500 && Date.now() + 30000 < retryUntil) {
        const timer = setTimeout(() => void this.register(approval, retryUntil, purpose), 30000);
        timer.unref();
        this.timers.set(purpose, timer);
      }
    }
  }

  onModuleDestroy() {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
