import { HttpException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService, type SqlExecutor } from './database.service.js';
import { config, cookie, fail, object, sha, text } from './admin-http.js';
import type { AdminRequest } from './admin-http.js';
import { AdminAuthService } from './admin-auth.service.js';
import { hashPassword, password } from './admin-password.js';
import { locks, recovery, channelById } from './admin-recovery-store.js';
import { staffRecord } from './staff-store.js';
import { invalidate, session } from './admin-session.js';
import { reserveLogin } from './admin-login-limits.js';
import { AdminRecoveryDelivery } from './admin-recovery-delivery.js';
import { applyPairedCredential, requireLegacyActivationTarget, type ActivationChallenge } from './admin-invitation.js';
@Injectable()
export class AdminCredentialService {
  constructor(private readonly db: DatabaseService, private readonly auth: AdminAuthService,
    private readonly delivery: AdminRecoveryDelivery) {}
  private async challenge(tx: SqlExecutor, hash: string) {
    const c = config();
    const row = (await tx.query<ActivationChallenge>(
      'SELECT * FROM admin_auth_challenges WHERE environment=$1 AND appid=$2 AND token_hash=$3 FOR UPDATE',
      [c.environment, c.appid, hash],
    )).rows[0];
    if (!row || row.state !== 'ISSUED' || Number(row.expires_at_ms) <= Date.now()) fail(422, 'OWNER_PROOF_REQUIRED');
    return row;
  }
  async complete(req: AdminRequest, input: unknown, activate: boolean) {
    this.auth.prelogin(req);
    const body = object(input, ['token', 'newPassword']);
    const token = text(body.token, 43, 43);
    if (Buffer.from(token, 'base64url').toString('base64url') !== token) {
      fail(400, 'INVALID_REQUEST');
    }
    const secret = password(body.newPassword);
    const digest = sha(token);
    const release = await reserveLogin(this.db, 'credential:' + digest, req.socket.remoteAddress || 'unknown');
    const hashed = await hashPassword(secret);
    const result = await this.db.transaction(async tx => {
      await locks(tx);
      const c = config();
      const challenge = await this.challenge(tx, digest);
      if (activate ? challenge.purpose !== 'ACTIVATE' : !['RESET', 'REPLACE_CHANNEL'].includes(challenge.purpose)) {
        fail(422, 'OWNER_PROOF_REQUIRED');
      }
      const row = await recovery(tx, challenge.request_id, true);
      if (cookie(req, c.cookie)) {
        try {
          const current = await session(tx, req);
          if (current.principal.staff!.staffId !== row.staff_id) fail(422, 'SELF_CHANGE_FORBIDDEN');
        } catch (error) {
          // Expired cookies must not prevent the real owner from recovering a forgotten password.
          if (!(error instanceof HttpException) || error.getStatus() !== 401) throw error;
        }
      }
      const member = await staffRecord(tx, c.appid, row.staff_id, true);
      if (row.state !== 'READY' || Number(row.expires_at_ms) <= Date.now() || row.staff_id !== challenge.staff_id
        || row.purpose !== challenge.purpose || Number(member.auth_version) !== Number(row.expected_auth_version)
        || member.status !== (activate ? 'INVITED' : 'ACTIVE')) fail(409, 'VERSION_CONFLICT');
      if (row.channel_id === null) {
        await applyPairedCredential(tx, row, challenge, digest);
      } else {
        if (activate) await requireLegacyActivationTarget(tx, row.staff_id);
        const channel = await channelById(tx, row);
        await this.delivery.channel(channel, row.purpose);
      }
      const credential = (await tx.query<{ password_hash: Buffer | null }>(
        'SELECT password_hash FROM admin_staff_credentials WHERE environment=$1 AND appid=$2 AND staff_id=$3 FOR UPDATE',
        [c.environment, c.appid, row.staff_id],
      )).rows[0];
      if (!credential || (activate && credential.password_hash)) fail(409, 'VERSION_CONFLICT');
      const now = Date.now();
      await tx.query(
        `UPDATE admin_staff_credentials SET password_hash=$4,salt=$5,credential_version=credential_version+1,
         password_changed_at_ms=$6 WHERE environment=$1 AND appid=$2 AND staff_id=$3`,
        [c.environment, c.appid, row.staff_id, hashed.hash, hashed.salt, now],
      );
      await tx.query(
        `UPDATE admin_staff_members SET status='ACTIVE',person_verified_at_ms=COALESCE(person_verified_at_ms,$4),
         auth_version=auth_version+1,updated_at_ms=$4 WHERE environment=$1 AND appid=$2 AND staff_id=$3`,
        [c.environment, c.appid, row.staff_id, now],
      );
      await tx.query(
        `UPDATE admin_auth_challenges SET state='CONSUMED',consumed_at_ms=$4
         WHERE environment=$1 AND appid=$2 AND challenge_id=$3`, [c.environment, c.appid, challenge.challenge_id, now],
      );
      await tx.query(
        `UPDATE admin_recovery_requests SET state='CONSUMED',closed_at_ms=$4
         WHERE environment=$1 AND appid=$2 AND request_id=$3`, [c.environment, c.appid, row.request_id, now],
      );
      if (row.purpose === 'REPLACE_CHANNEL') {
        await tx.query(
          `UPDATE admin_recovery_channels SET status='REVOKED'
           WHERE environment=$1 AND appid=$2 AND staff_id=$3 AND status='VERIFIED'`,
          [c.environment, c.appid, row.staff_id],
        );
        await tx.query(
          `UPDATE admin_recovery_channels SET status='VERIFIED',verified_at_ms=$4
           WHERE environment=$1 AND appid=$2 AND channel_id=$3`, [c.environment, c.appid, row.channel_id, now],
        );
      }
      await invalidate(tx, row.staff_id);
      await tx.query(
        `INSERT INTO admin_audit_events(environment,appid,event_id,actor_id,auth_source,action,target_id,
         before_version,after_version,reason,redacted_detail,created_at_ms)
         VALUES($1,$2,$3,$4,'SYSTEM',$5,$4,$6,$7,'本人一次性凭证消费','{}',$8)`,
        [c.environment, c.appid, randomUUID(), row.staff_id, activate ? 'auth.activate' : 'auth.reset',
          Number(member.auth_version), Number(member.auth_version) + 1, now],
      );
      return { ok: true };
    });
    await release();
    return result;
  }
}
