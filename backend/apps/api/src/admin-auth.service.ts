import { webAdminCredentialName, webAdminGrants, webAdminUsername } from './web-admin-access.js';
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService, type SqlExecutor } from './database.service.js';
import { staffRecord } from './staff-store.js';
import { config, cookie, cookieValue, equal, fail, header, object, origin, randomToken, sha, signed, text, uuid } from './admin-http.js';
import type { AdminRequest, AdminResponse } from './admin-http.js';
import { hashPassword, password, verifyPassword, type Credential } from './admin-password.js';
import { audit, invalidate, meView, session, sessionCsrf, sessionView, type WebSession } from './admin-session.js';
import { reserveLogin } from './admin-login-limits.js';

@Injectable()
export class AdminAuthService {
  constructor(private readonly db: DatabaseService) {}

  csrf(req: AdminRequest, res: AdminResponse) {
    const c = config();
    if (header(req, 'origin')) origin(req);
    const expiry = Date.now() + 600000;
    const value = expiry + '.' + randomToken();
    const token = value + '.' + signed('prelogin:' + value);
    res.setHeader('Set-Cookie', cookieValue(c.challenge, token, 600));
    return { csrfToken: token, expiresAt: new Date(expiry).toISOString() };
  }

  prelogin(req: AdminRequest) {
    origin(req);
    const value = header(req, 'x-csrf-token');
    if (!equal(value, cookie(req, config().challenge)) || value.length > 128) fail(403, 'CSRF_INVALID');
    const [expiry, nonce, signature, extra] = value.split('.');
    if (extra || !/^[A-Za-z0-9_-]{43}$/.test(nonce || '') || !signature
      || !/^\d{13}$/.test(expiry) || Number(expiry) <= Date.now() || Number(expiry) > Date.now() + 600000
      || !equal(signature, signed('prelogin:' + expiry + '.' + nonce))) fail(403, 'CSRF_INVALID');
  }

  private async credential(tx: SqlExecutor, username: string, lock = false) {
    const c = config();
    return (await tx.query<Credential>(
      `SELECT staff_id,username,password_hash,salt,algorithm,scrypt_n,scrypt_r,scrypt_p,credential_version
       FROM admin_staff_credentials WHERE environment=$1 AND appid=$2 AND username=$3`
        + (lock ? ' FOR UPDATE' : ''), [c.environment, c.appid, username],
    )).rows[0];
  }

  async login(req: AdminRequest, res: AdminResponse, input: unknown) {
    this.prelogin(req);
    const body = object(input, ['username', 'password']);
    const username = text(body.username, 3, 32);
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) fail(400, 'INVALID_REQUEST');
    const value = password(body.password);
    const release = await reserveLogin(this.db, username, req.socket.remoteAddress || 'unknown');
    const credential = username === webAdminUsername
      ? await this.credential(this.db, webAdminCredentialName) : undefined;
    if (!await verifyPassword(value, credential) || !credential) fail(401, 'AUTH_FAILED');
    const c = config();
    const token = randomToken();
    const result = await this.db.transaction(async tx => {
      const member = await staffRecord(tx, c.appid, credential.staff_id, true);
      const current = await this.credential(tx, webAdminCredentialName, true);
      if (!current || Number(current.credential_version) !== Number(credential.credential_version)
        || member.status !== 'ACTIVE' || member.person_verified_at_ms === null) fail(401, 'AUTH_FAILED');
      const grants = await webAdminGrants(tx, c.appid, member.staff_id, true);
      if (!grants.some(grant => grant.role === 'ADMIN')) fail(403, 'PERMISSION_DENIED');
      const now = Date.now();
      // Rotate an existing session rather than accepting a caller-selected session identifier.
      const previous = cookie(req, c.cookie);
      if (previous) await tx.query(
        `UPDATE admin_web_sessions SET revoked_at_ms=$4
         WHERE environment=$1 AND appid=$2 AND token_hash=$3 AND staff_id=$5`,
        [c.environment, c.appid, sha(previous), now, member.staff_id],
      );
      await tx.query(
        `INSERT INTO admin_web_sessions(environment,appid,session_id,staff_id,token_hash,role,
          auth_version,permissions_version,csrf_hash,created_at_ms,absolute_expires_at_ms,last_activity_at_ms,reauth_at_ms)
         VALUES($1,$2,$3,$4,$5,'ADMIN',$6,$7,$8,$9,$10,$9,$9)`,
        [c.environment, c.appid, randomUUID(), member.staff_id, sha(token), member.auth_version,
          member.permissions_version, sha(sessionCsrf(token)), now, now + 7200000],
      );
      const value = await session(tx, { ...req, headers: { cookie: c.cookie + '=' + token } });
      await audit(tx, value.principal, 'auth.login', member.staff_id, '员工密码登录');
      return meView(value);
    });
    await release();
    res.setHeader('Set-Cookie', [cookieValue(c.cookie, token, 7200), cookieValue(c.challenge, '', 0)]);
    return result;
  }

  async me(req: AdminRequest) {
    return meView(await session(this.db, req));
  }

  async logout(req: AdminRequest, res: AdminResponse) {
    await this.db.transaction(async tx => {
      const value = await session(tx, req, true, false, true);
      const c = config();
      await tx.query(
        'UPDATE admin_web_sessions SET revoked_at_ms=$4 WHERE environment=$1 AND appid=$2 AND session_id=$3',
        [c.environment, c.appid, value.row.session_id, Date.now()],
      );
      await audit(tx, value.principal, 'auth.logout', value.row.staff_id, '本人退出');
    });
    res.setHeader('Set-Cookie', cookieValue(config().cookie, '', 0));
    return { ok: true };
  }

  async provePassword(req: AdminRequest, input: unknown, change = false) {
    const body = object(input, change ? ['currentPassword', 'newPassword'] : ['password']);
    const clear = password(change ? body.currentPassword : body.password);
    const next = change ? password(body.newPassword) : null;
    if (next === clear) fail(400, 'INVALID_REQUEST');
    const before = await session(this.db, req, true);
    const c = config();
    const row = (await this.db.query<{ username: string }>(
      'SELECT username FROM admin_staff_credentials WHERE environment=$1 AND appid=$2 AND staff_id=$3',
      [c.environment, c.appid, before.row.staff_id],
    )).rows[0];
    if (!row) fail(401, 'SESSION_EXPIRED');
    const release = await reserveLogin(this.db, row.username, req.socket.remoteAddress || 'unknown');
    const credential = await this.credential(this.db, row.username);
    if (!await verifyPassword(clear, credential) || !credential) fail(401, 'AUTH_FAILED');
    const hashed = next ? await hashPassword(next) : null;
    const result = await this.db.transaction(async tx => {
      const current = await session(tx, req, true, false, true);
      if (current.row.staff_id !== before.row.staff_id) fail(401, 'SESSION_EXPIRED');
      const latest = await this.credential(tx, row.username, true);
      if (!latest || Number(latest.credential_version) !== Number(credential.credential_version)) {
        fail(401, 'SESSION_EXPIRED');
      }
      const now = Date.now();
      if (hashed) {
        await tx.query(
          `UPDATE admin_staff_credentials SET password_hash=$4,salt=$5,credential_version=credential_version+1,
            password_changed_at_ms=$6 WHERE environment=$1 AND appid=$2 AND staff_id=$3`,
          [c.environment, c.appid, current.row.staff_id, hashed.hash, hashed.salt, now],
        );
        await tx.query(
          `UPDATE admin_staff_members SET auth_version=auth_version+1,updated_at_ms=$4
           WHERE environment=$1 AND appid=$2 AND staff_id=$3`,
          [c.environment, c.appid, current.row.staff_id, now],
        );
        await invalidate(tx, current.row.staff_id);
      } else {
        await tx.query(
          'UPDATE admin_web_sessions SET reauth_at_ms=$4 WHERE environment=$1 AND appid=$2 AND session_id=$3',
          [c.environment, c.appid, current.row.session_id, now],
        );
      }
      await audit(tx, current.principal, change ? 'auth.change-password' : 'auth.reauth', current.row.staff_id, '本人密码验证');
      return change ? { ok: true } : { reauthExpiresAt: new Date(now + 300000).toISOString() };
    });
    await release();
    return result;
  }

  async sessions(req: AdminRequest) {
    const value = await session(this.db, req);
    const c = config();
    const rows = (await this.db.query<WebSession>(
      `SELECT session_id,created_at_ms,last_activity_at_ms,absolute_expires_at_ms FROM admin_web_sessions
       WHERE environment=$1 AND appid=$2 AND staff_id=$3 AND revoked_at_ms IS NULL
         AND absolute_expires_at_ms>$4 AND last_activity_at_ms>$5
       ORDER BY created_at_ms DESC LIMIT 100`,
      [c.environment, c.appid, value.row.staff_id, Date.now(), Date.now() - 1800000],
    )).rows;
    return { items: rows.map(row => sessionView(row, row.session_id === value.row.session_id)) };
  }

  async revoke(req: AdminRequest, target?: string) {
    if (target) uuid(target);
    return this.db.transaction(async tx => {
      const value = await session(tx, req, true, false, true);
      const c = config();
      if (target) {
        const found = (await tx.query(
          `SELECT session_id FROM admin_web_sessions
           WHERE environment=$1 AND appid=$2 AND staff_id=$3 AND session_id=$4 FOR UPDATE`,
          [c.environment, c.appid, value.row.staff_id, target],
        )).rows[0];
        if (!found) fail(404, 'RESOURCE_NOT_FOUND');
      }
      await tx.query(
        `UPDATE admin_web_sessions SET revoked_at_ms=$4 WHERE environment=$1 AND appid=$2 AND staff_id=$3
         AND revoked_at_ms IS NULL AND session_id ${target ? '=' : '<>'} $5`,
        [c.environment, c.appid, value.row.staff_id, Date.now(), target || value.row.session_id],
      );
      await audit(tx, value.principal, 'auth.revoke-session', target || value.row.staff_id, '本人撤销会话');
      return { ok: true };
    });
  }

  async activity(req: AdminRequest, input: unknown) {
    if (object(input, ['kind']).kind !== 'USER_ACTION') fail(400, 'INVALID_REQUEST');
    return this.db.transaction(async tx => {
      const value = await session(tx, req, true, false, true);
      const c = config();
      await tx.query(
        `UPDATE admin_web_sessions SET last_activity_at_ms=GREATEST(last_activity_at_ms,$4)
         WHERE environment=$1 AND appid=$2 AND session_id=$3`,
        [c.environment, c.appid, value.row.session_id, Date.now()],
      );
      return { ok: true };
    });
  }
}
