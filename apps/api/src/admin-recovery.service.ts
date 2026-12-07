import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from './database.service.js';
import { config, fail, object, randomToken, sha, text, uuid, version } from './admin-http.js';
import type { AdminRequest } from './admin-http.js';
import { session } from './admin-session.js';
import { staffRecord, staffGrants } from './staff-store.js';
import { AdminRecoveryDelivery, type RecoveryChannel } from './admin-recovery-delivery.js';
import { control } from './admin-recovery-control.js';
import { cancelOpen, channelById, issue, openStates, recovery, recoveryView, type RecoveryRow } from './admin-recovery-store.js';

@Injectable()
export class AdminRecoveryService {
  constructor(private readonly db: DatabaseService, private readonly delivery: AdminRecoveryDelivery) {}

  async create(req: AdminRequest, target: string, input: unknown) {
    uuid(target);
    const body = object(input, ['purpose', 'expectedAuthVersion', 'reason']);
    const purpose = text(body.purpose);
    if (!['ACTIVATE', 'RESET', 'REPLACE_CHANNEL'].includes(purpose)) fail(400, 'INVALID_REQUEST');
    const expected = version(body.expectedAuthVersion);
    const reason = text(body.reason);
    return control(this.db, req, 'staff.recovery', target, { purpose, expected, reason },
      'admin.accounts.manage', async (tx, p) => {
        if (p.staff!.staffId === target) fail(422, 'SELF_CHANGE_FORBIDDEN');
        const c = config();
        const member = await staffRecord(tx, c.appid, target, true);
        if (Number(member.auth_version) !== expected) fail(409, 'VERSION_CONFLICT');
        if (member.status !== (purpose === 'ACTIVATE' ? 'INVITED' : 'ACTIVE')) fail(409, 'VERSION_CONFLICT');
        if (purpose !== 'ACTIVATE' && member.person_verified_at_ms === null) fail(422, 'OWNER_PROOF_REQUIRED');
        const channel = this.delivery.available() ? (await tx.query<RecoveryChannel>(
          `SELECT * FROM admin_recovery_channels WHERE environment=$1 AND appid=$2 AND staff_id=$3 AND status=$4
           ORDER BY created_at_ms DESC,channel_id LIMIT 1 FOR UPDATE`,
          [c.environment, c.appid, target, purpose === 'REPLACE_CHANNEL' ? 'PENDING' : 'VERIFIED'],
        )).rows[0] : undefined;
        if (channel) await this.delivery.channel(channel, purpose);
        await cancelOpen(tx, target);
        const nonce = channel?.channel_kind === 'WECHAT_OWNER' && purpose !== 'REPLACE_CHANNEL' ? randomToken() : null;
        const now = Date.now();
        const row: RecoveryRow = { request_id: randomUUID(), staff_id: target, requested_by: p.staff!.staffId,
          purpose: purpose as RecoveryRow['purpose'], state: 'REQUESTED', channel_id: channel?.channel_id || null,
          expected_auth_version: expected, expires_at_ms: now + 86400000, proof_digest: nonce ? sha(nonce) : null };
        await tx.query(
          `INSERT INTO admin_recovery_requests(environment,appid,request_id,staff_id,requested_by,purpose,state,
           channel_id,expected_auth_version,expires_at_ms,created_at_ms,proof_digest)
           VALUES($1,$2,$3,$4,$5,$6,'REQUESTED',$7,$8,$9,$10,$11)`,
          [c.environment, c.appid, row.request_id, target, row.requested_by, purpose, row.channel_id, expected,
            row.expires_at_ms, now, row.proof_digest],
        );
        if (channel && purpose !== 'REPLACE_CHANNEL') {
          if (nonce) await this.delivery.deliver(channel, row.request_id, 'owner-confirm', nonce);
          else await issue(tx, row, channel, this.delivery);
        }
        return recoveryView(row);
      });
  }
  async read(req: AdminRequest, id: string) {
    uuid(id);
    const p = (await session(this.db, req)).principal;
    if (!p.staff!.grants.some(grant => grant.role === 'ADMIN' && grant.scope.kind === 'PLATFORM'
      && grant.scope.id === '*' && ['admin.accounts.manage', 'admin.accounts.recover'].includes(grant.permission))) {
      fail(403, 'PERMISSION_DENIED');
    }
    return recoveryView(await recovery(this.db, id));
  }
  async cancel(req: AdminRequest, id: string, input: unknown) {
    uuid(id);
    const body = object(input, ['reason']);
    const reason = text(body.reason);
    return control(this.db, req, 'recovery.cancel', id, { reason }, 'admin.accounts.manage', async tx => {
      const c = config();
      const row = await recovery(tx, id, true);
      if (!openStates.includes(row.state)) fail(409, 'VERSION_CONFLICT');
      await tx.query(
        `UPDATE admin_recovery_requests SET state='CANCELLED',closed_at_ms=$4
         WHERE environment=$1 AND appid=$2 AND request_id=$3`, [c.environment, c.appid, id, Date.now()],
      );
      await tx.query(
        `UPDATE admin_auth_challenges SET state='CANCELLED'
         WHERE environment=$1 AND appid=$2 AND request_id=$3 AND state='ISSUED'`, [c.environment, c.appid, id],
      );
      row.state = 'CANCELLED';
      return recoveryView(row);
    });
  }
  async approve(req: AdminRequest, id: string, input: unknown) {
    uuid(id);
    const body = object(input, ['decision', 'proofReference', 'reason']);
    const decision = text(body.decision);
    if (!['APPROVE', 'REJECT'].includes(decision)) fail(400, 'INVALID_REQUEST');
    const reference = uuid(body.proofReference);
    const reason = text(body.reason);
    return control(this.db, req, 'recovery.approve', id, { decision, reference, reason },
      'admin.accounts.recover', async (tx, p) => {
        const c = config();
        const row = await recovery(tx, id, true);
        const actor = p.staff!.staffId;
        if (actor === row.staff_id || actor === row.requested_by) fail(422, 'SELF_CHANGE_FORBIDDEN');
        if (row.purpose !== 'REPLACE_CHANNEL' || row.state !== 'REQUESTED' || Number(row.expires_at_ms) <= Date.now()) {
          fail(409, 'VERSION_CONFLICT');
        }
        const target = await staffRecord(tx, c.appid, row.staff_id, true);
        if (target.status !== 'ACTIVE' || Number(target.auth_version) !== Number(row.expected_auth_version)) {
          fail(409, 'VERSION_CONFLICT');
        }
        const proof = await this.delivery.proof(reference, 'APPROVE');
        if (proof.requestId !== id || proof.staffId !== row.staff_id || proof.approverId !== actor) {
          fail(422, 'OWNER_PROOF_REQUIRED');
        }
        // The locked recovery request serializes its votes. The approval ledger is append-only.
        const existing = (await tx.query<{ approver_staff_id: string }>(
          `SELECT approver_staff_id FROM admin_recovery_approvals WHERE environment=$1 AND appid=$2 AND request_id=$3`,
          [c.environment, c.appid, id],
        )).rows;
        if (existing.some(item => item.approver_staff_id === actor)) fail(409, 'IDENTITY_CONFLICT');
        await tx.query(
          `INSERT INTO admin_recovery_approvals(environment,appid,request_id,approver_staff_id,decision,proof_digest,decided_at_ms)
           VALUES($1,$2,$3,$4,$5,$6,$7)`, [c.environment, c.appid, id, actor, decision, sha(JSON.stringify(proof)), Date.now()],
        );
        if (decision === 'REJECT') {
          await cancelOpen(tx, row.staff_id);
          row.state = 'CANCELLED';
        } else if (existing.length === 1) {
          // Re-read the first approver's current authority; withdrawn recovery rights do not remain a vote.
          const previous = await staffRecord(tx, c.appid, existing[0].approver_staff_id, true);
          const grants = await staffGrants(tx, c.appid, previous.staff_id, true);
          if (previous.status !== 'ACTIVE' || previous.person_verified_at_ms === null || !grants.some(grant =>
            grant.role === 'ADMIN' && grant.permission === 'admin.accounts.recover'
            && grant.scope.kind === 'PLATFORM' && grant.scope.id === '*')) fail(403, 'PERMISSION_DENIED');
          await issue(tx, row, await channelById(tx, row), this.delivery);
        }
        return recoveryView(row);
      });
  }
}
