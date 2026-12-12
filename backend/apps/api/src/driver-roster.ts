import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Identity } from './access.js';
import type { Trip } from './catalog.service.js';
import type { CloudCatalogService } from './cloud-catalog.service.js';
import type { SqlExecutor } from './database.service.js';
import { config, fail, header, object, sha, uuid, type AdminRequest } from './admin-http.js';
import { audit, session } from './admin-session.js';
import { requireBusiness } from './admin-business-policy.js';
import { loadCloudIdentities, qualifiedDriverChoices, validIdentity } from './cloud-checkin-identity.js';
import { assertDriverUnassigned } from './checkin-schedule-read-port.js';
import { staffLink } from './staff-store.js';

export async function driverRoster(tx: SqlExecutor, appid: string) {
  const people = await loadCloudIdentities(tx, appid);
  const names = new Map(qualifiedDriverChoices(people, appid).map(d => [d.accountId, d.label]));
  return people.flatMap(user => {
    if (!user.driverId || (!names.has(user.id) && !user.driverPaused)) return [];
    return [{
      accountId: user.id, driverId: user.driverId, version: user.driverRevision ?? 0,
      paused: !!user.driverPaused,
      label: names.get(user.id) ?? user.name + ' · ' + user.id.slice(-6),
    }];
  });
}

export async function changeDriver(catalog: CloudCatalogService, req: AdminRequest, body: unknown) {
  const input = object(body, ['accountId', 'driverId', 'action', 'version']);
  const id = uuid(input.accountId);
  const action = input.action;
  const key = header(req, 'idempotency-key');
  if (!['pause', 'resume', 'delete'].includes(String(action)) || typeof action !== 'string'
    || !Number.isSafeInteger(input.version) || !/^[A-Za-z0-9_-]{16,64}$/.test(key)) fail(400, 'INVALID_REQUEST');
  return catalog.snapshot(async (tx, appid, rows) => {
    const p = (await session(tx, req, true, true, true)).principal;
    requireBusiness(p, ['admin.checkin.configure']);
    const values = [config().environment, appid, p.staff!.staffId, 'driver.manage', id, key];
    const hash = sha(JSON.stringify(input));
    const prior = (await tx.query<{ payload_hash: string }>(
      `SELECT payload_hash FROM admin_operation_results WHERE environment=$1 AND appid=$2
       AND canonical_actor_id=$3 AND action=$4 AND target_id=$5 AND request_key=$6 FOR UPDATE`, values,
    )).rows[0];
    if (prior) {
      if (prior.payload_hash !== hash) fail(409, 'IDEMPOTENCY_MISMATCH');
      return { ok: true };
    }
    const row = (await tx.query<{ identity: Identity }>(
      'SELECT identity FROM auth_users WHERE appid=$1 AND id=$2 FOR UPDATE', [appid, id],
    )).rows[0];
    const user = row?.identity;
    if (!validIdentity(user) || !user.driverId || user.driverId !== input.driverId
      || (user.driverRevision ?? 0) !== input.version || !user.roles.includes('USER')
      || user.roles.includes('MERCHANT') || !!user.driverPaused === user.roles.includes('DRIVER')
      || (action !== 'delete' && (action === 'resume') !== !!user.driverPaused)) {
      throw new ConflictException('司机身份已变化，请刷新后再操作');
    }
    if (await staffLink(tx, appid, id, true)) throw new ConflictException('员工授权请在员工管理中处理');
    const invite = await tx.query(
      'SELECT claimed_by FROM driver_carrier_invitations WHERE appid=$1 AND claimed_by=$2 AND merchant_id=$3 FOR UPDATE',
      [appid, id, user.merchantId],
    );
    if (!invite.rows.length) throw new ConflictException('该司机未通过车队邀请绑定，请核对授权来源');
    if (action !== 'resume') {
      await assertDriverUnassigned(tx, appid, user.driverId,
        rows.filter(r => r.kind === 'trips').map(r => r.body as Trip));
      user.roles = user.roles.filter(r => r !== 'DRIVER');
      user.permissions = user.permissions.filter(code => code !== 'driver.tasks');
      user.driverPaused = true;
      await tx.query("DELETE FROM auth_sessions WHERE user_id=$1 AND role='DRIVER'", [id]);
      if (action === 'delete') {
        delete user.driverId;
        delete user.merchantId;
        delete user.fleetKind;
        delete user.driverPaused;
        await tx.query(
          'UPDATE driver_carrier_invitations SET claimed_by=NULL,claimed_ms=NULL,expires_ms=0 WHERE appid=$1 AND claimed_by=$2',
          [appid, id],
        );
      }
    } else {
      user.roles.push('DRIVER');
      user.permissions.push('driver.tasks');
      delete user.driverPaused;
    }
    const version = user.driverRevision ?? 0;
    user.driverRevision = version + 1;
    await tx.query('UPDATE auth_users SET identity=$1 WHERE appid=$2 AND id=$3', [JSON.stringify(user), appid, id]);
    if (action === 'resume' && !(await driverRoster(tx, appid)).some(d => d.accountId === id && !d.paused)) {
      throw new ConflictException('司机或承运商资格无效，暂不能启用');
    }
    await audit(tx, p, 'driver.' + action, id, '维护司机绑定', version, version + 1);
    await tx.query(
      `INSERT INTO admin_operation_results(environment,appid,canonical_actor_id,action,target_id,request_key,
       operation_id,payload_hash,state,response_code,result,created_at_ms,updated_at_ms)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'SUCCEEDED',201,$9,$10,$10)`,
      [...values, randomUUID(), hash, '{"ok":true}', Date.now()],
    );
    return { ok: true };
  });
}
