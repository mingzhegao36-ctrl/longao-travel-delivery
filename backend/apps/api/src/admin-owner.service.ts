import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from './database.service.js';
import { config, equal, fail, header, object, sha, text, uuid } from './admin-http.js';
import type { AdminRequest } from './admin-http.js';
import { AdminRecoveryDelivery } from './admin-recovery-delivery.js';
import { channelById, issue, locks, recovery, recoveryView } from './admin-recovery-store.js';
import { wechatPrincipalByHash } from './staff-identity.js';
import { staffLink, staffRecord } from './staff-store.js';
import { consumeProof, recordProof } from './admin-owner-proof.js';
import { control } from './admin-recovery-control.js';
import { invalidate } from './admin-session.js';
import { staffView } from './admin-staff-store.js';
import { reserveLogin } from './admin-login-limits.js';

@Injectable()
export class AdminOwnerService {
  constructor(private readonly db: DatabaseService, private readonly delivery: AdminRecoveryDelivery) {}
  async confirm(req: AdminRequest, input: unknown) {
    const body = object(input, ['requestId', 'proofNonce']);
    const id = uuid(body.requestId);
    const nonce = text(body.proofNonce, 43, 43);
    const authorization = header(req, 'authorization');
    if (!/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization)) fail(401, 'SESSION_EXPIRED');
    const c = config();
    const tokenHash = sha(authorization.slice(7));
    const before = await wechatPrincipalByHash(this.db, c.appid, tokenHash);
    if (before.role !== 'USER') fail(403, 'PERMISSION_DENIED');
    const release = await reserveLogin(this.db, 'owner:' + before.identity.id, req.socket.remoteAddress || 'unknown');
    const result = await this.db.transaction(async tx => {
      await locks(tx);
      const p = await wechatPrincipalByHash(tx, c.appid, tokenHash, true);
      if (p.role !== 'USER') fail(403, 'PERMISSION_DENIED');
      const found = (await tx.query(
        'SELECT request_id FROM admin_recovery_requests WHERE environment=$1 AND appid=$2 AND request_id=$3',
        [c.environment, c.appid, id],
      )).rows[0];
      if (!found) {
        const proof = await this.delivery.proof(id, 'BIND');
        if (proof.subjectId !== p.identity.id || !proof.nonceHash || !equal(proof.nonceHash, sha(nonce))) {
          fail(422, 'OWNER_PROOF_REQUIRED');
        }
        const member = await staffRecord(tx, c.appid, proof.staffId, true);
        if (member.status !== 'ACTIVE' || member.person_verified_at_ms === null) fail(409, 'VERSION_CONFLICT');
        await recordProof(tx, proof, Number(member.auth_version));
        await this.ownerAudit(tx, p.identity.id, 'identity.owner-confirm', proof.staffId);
        return { requestId: id, staffId: proof.staffId, state: 'OWNER_VERIFIED', expiresAt: new Date(proof.expiresAt).toISOString() };
      }
      const row = await recovery(tx, id, true);
      const member = await staffRecord(tx, c.appid, row.staff_id, true);
      if (row.state !== 'REQUESTED' || row.purpose === 'REPLACE_CHANNEL' || Number(row.expires_at_ms) <= Date.now()
        || member.status !== (row.purpose === 'ACTIVATE' ? 'INVITED' : 'ACTIVE')
        || Number(member.auth_version) !== Number(row.expected_auth_version)) fail(409, 'VERSION_CONFLICT');
      const channel = await channelById(tx, row);
      if (channel.channel_kind !== 'WECHAT_OWNER' || channel.provider_reference !== p.identity.id
        || !row.proof_digest || !equal(row.proof_digest, sha(nonce))) fail(422, 'OWNER_PROOF_REQUIRED');
      await issue(tx, row, channel, this.delivery);
      await tx.query(
        'UPDATE admin_recovery_requests SET proof_digest=NULL WHERE environment=$1 AND appid=$2 AND request_id=$3',
        [c.environment, c.appid, id],
      );
      await this.ownerAudit(tx, p.identity.id, 'recovery.owner-confirm', row.staff_id);
      return recoveryView(row);
    });
    await release();
    return result;
  }
  private async ownerAudit(tx: import('./database.service.js').SqlExecutor, actor: string, action: string, target: string) {
    const c = config();
    await tx.query(
      `INSERT INTO admin_audit_events(environment,appid,event_id,actor_id,auth_source,action,target_id,reason,
       redacted_detail,created_at_ms) VALUES($1,$2,$3,$4,'WECHAT',$5,$6,'微信本人确认','{}',$7)`,
      [c.environment, c.appid, randomUUID(), actor, action, target, Date.now()],
    );
  }
  async bind(req: AdminRequest, target: string, input: unknown) {
    uuid(target);
    const body = object(input, ['provider', 'providerSubjectId', 'proofReference', 'reason']);
    if (body.provider !== 'WECHAT_AUTH_USER') fail(400, 'INVALID_REQUEST');
    const subject = uuid(body.providerSubjectId);
    const reference = uuid(body.proofReference);
    const reason = text(body.reason);
    return control(this.db, req, 'staff.identity-link', target, { subject, reference, reason },
      'admin.accounts.manage', async (tx, p) => {
        const c = config();
        if (p.staff!.staffId === target) fail(422, 'SELF_CHANGE_FORBIDDEN');
        const member = await staffRecord(tx, c.appid, target, true);
        if (member.status !== 'ACTIVE' || member.person_verified_at_ms === null) fail(409, 'VERSION_CONFLICT');
        // Never transfer a historical alias, including revoked links, to another canonical person.
        if (await staffLink(tx, c.appid, subject, true)) fail(409, 'IDENTITY_CONFLICT');
        const canonical = (await tx.query<{ staff_id: string }>(
          'SELECT staff_id FROM admin_staff_members WHERE environment=$1 AND appid=$2 AND staff_id=$3',
          [c.environment, c.appid, subject],
        )).rows[0];
        if (canonical && canonical.staff_id !== target) fail(409, 'IDENTITY_CONFLICT');
        const user = (await tx.query<{ identity: unknown }>(
          'SELECT identity FROM auth_users WHERE appid=$1 AND id=$2 FOR UPDATE', [c.appid, subject],
        )).rows[0];
        const identity = user && (typeof user.identity === 'string' ? JSON.parse(user.identity) : user.identity);
        if (!identity || identity.enabled !== true || !Array.isArray(identity.roles) || !identity.roles.includes('USER')) {
          fail(422, 'OWNER_PROOF_REQUIRED');
        }
        await consumeProof(tx, reference, target, subject, Number(member.auth_version));
        await tx.query(
          `INSERT INTO admin_staff_identity_links(environment,appid,link_id,staff_id,provider,provider_subject_id,
           status,verified_by,verified_at_ms) VALUES($1,$2,$3,$4,'WECHAT_AUTH_USER',$5,'ACTIVE',$6,$7)`,
          [c.environment, c.appid, randomUUID(), target, subject, p.staff!.staffId, Date.now()],
        );
        await tx.query(
          `UPDATE admin_staff_members SET auth_version=auth_version+1,updated_at_ms=$4
           WHERE environment=$1 AND appid=$2 AND staff_id=$3`, [c.environment, c.appid, target, Date.now()],
        );
        await invalidate(tx, target);
        return staffView(tx, target);
      });
  }
}
