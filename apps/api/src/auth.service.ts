import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseService } from './database.service.js';
import { basePermissions, roleNames, type Identity, type Principal, type Role } from './access.js';
import { demoIdentities } from './demo-data.js';
import { staffIdentityEnabled } from './staff-permissions.js';
import { resolveWechatIdentity, wechatPrincipalByHash } from './staff-identity.js';
import { accountProfile, updateAccountProfile } from './account-profile.js';
import { AccountPhone } from './account-phone.js';

const ttl = 2 * 60 * 60 * 1000;
interface Session { userId: string; role: Role; expires: number }
export function demoEnabled() {
  return process.env.NODE_ENV === 'development' && process.env.DEMO_AUTH_ENABLED === 'true'
    && process.env.HOST === '127.0.0.1';
}
function validIdentity(value: unknown): value is Identity {
  if (!value || typeof value !== 'object') return false;
  const u = value as Identity;
  return typeof u.name === 'string' && typeof u.enabled === 'boolean'
    && Array.isArray(u.roles) && u.roles.length > 0 && u.roles.every(r => Object.hasOwn(roleNames, r))
    && Array.isArray(u.permissions) && u.permissions.every(p => typeof p === 'string');
}
function hash(token: string) { return createHash('sha256').update(token).digest('hex'); }
@Injectable()
export class AuthService {
  readonly demoUsers = new Map(demoIdentities().map(u => [u.id, u]));
  private readonly sessions = new Map<string, Session>();
  private readonly phones: AccountPhone;
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {
    this.phones = new AccountPhone(db, this.demoUsers);
  }
  bindPhone(p: Principal, body: unknown) { return this.phones.bind(p, body); }
  boundPhone(p: Principal) { return this.phones.bound(p); }
  accounts() {
    if (!demoEnabled()) throw new NotFoundException();
    return [...this.demoUsers.values()].map(u => ({ id: u.id, name: u.name, role: u.roles[0], roleName: roleNames[u.roles[0]!] }));
  }
  private token() { return randomBytes(32).toString('base64url'); }
  private prune() {
    for (const [key, session] of this.sessions) if (session.expires <= Date.now()) this.sessions.delete(key);
  }
  async demoLogin(accountId: unknown) {
    if (!demoEnabled()) throw new NotFoundException();
    const user = typeof accountId === 'string' ? this.demoUsers.get(accountId) : undefined;
    if (!user?.enabled) throw new BadRequestException('请选择有效的演示账号');
    this.prune();
    if (this.sessions.size >= 500) throw new ServiceUnavailableException('演示会话已满，请稍后重试');
    const token = this.token();
    this.sessions.set(hash(token), { userId: user.id, role: user.roles[0]!, expires: Date.now() + ttl });
    return { token, expiresIn: ttl / 1000, profile: this.profile({ identity: user, role: user.roles[0]!, demo: true, tokenHash: hash(token) }) };
  }
  async wechatLogin(code: unknown) {
    if (typeof code !== 'string' || code.length < 1 || code.length > 256) throw new BadRequestException('登录凭证无效，请重试');
    const appid = process.env.WECHAT_APP_ID;
    const secret = process.env.WECHAT_APP_SECRET;
    if (!appid || !secret) throw new ServiceUnavailableException('微信登录尚未配置，请联系管理员');
    if (await this.db.state() !== 'connected') throw new ServiceUnavailableException('账号数据库尚未就绪');
    let result: { openid?: unknown; errcode?: unknown };
    try {
      const query = new URLSearchParams({ appid, secret, js_code: code, grant_type: 'authorization_code' });
      const response = await fetch(`https://api.weixin.qq.com/sns/jscode2session?${query}`, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error('upstream');
      result = await response.json() as typeof result;
    } catch { throw new ServiceUnavailableException('微信登录服务暂时不可用'); }
    if (!result || result.errcode || typeof result.openid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(result.openid)) throw new UnauthorizedException('微信凭证已失效，请重新登录');
    const token = this.token();
    const tokenHash = hash(token);
    const identity = await this.db.transaction(async tx => {
      const data = [randomUUID(), appid, result.openid, JSON.stringify({ name: '微信用户', roles: ['USER'], permissions: basePermissions.USER, enabled: true })];
      await tx.query(this.db.dialect === 'mysql'
        ? `INSERT INTO auth_users(id,appid,openid,identity) VALUES($1,$2,$3,$4) ON DUPLICATE KEY UPDATE updated_at=CURRENT_TIMESTAMP(3)`
        : `INSERT INTO auth_users(id,appid,openid,identity) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(appid,openid) DO UPDATE SET updated_at=now()`, data);
      const row = (await tx.query<{id:string;identity:Identity}>(
        'SELECT id,identity FROM auth_users WHERE appid=$1 AND openid=$2 FOR UPDATE', [appid, result.openid])).rows[0];
      if (!row || !validIdentity(row.identity) || !row.identity.enabled) throw new ForbiddenException('账号已停用或未获有效身份');
      const identity = { ...row.identity, id: row.id };
      const resolved = staffIdentityEnabled()
        ? await resolveWechatIdentity(tx, appid, identity, undefined, tokenHash)
        : { identity, role: identity.roles.includes('USER') ? 'USER' as const : identity.roles[0]! };
      await tx.query('INSERT INTO auth_sessions(token_hash,user_id,role,expires_at) VALUES($1,$2,$3,$4)',
        [tokenHash, identity.id, resolved.role, new Date(Date.now() + ttl)]);
      return resolved;
    });
    return { token, expiresIn: ttl / 1000, profile: this.profile({ ...identity, demo: false, tokenHash }) };
  }

  async authenticate(header: string | undefined): Promise<Principal> {
    if (!header?.match(/^Bearer [A-Za-z0-9_-]{43}$/)) throw new UnauthorizedException('请先登录');
    const tokenHash = hash(header.slice(7));
    this.prune();
    const session = demoEnabled() ? this.sessions.get(tokenHash) : undefined;
    if (session) {
      const identity = this.demoUsers.get(session.userId);
      if (!identity?.enabled || !identity.roles.includes(session.role)) throw new UnauthorizedException('身份已失效，请重新登录');
      return { identity, role: session.role, demo: true, tokenHash };
    }
    // An unconfigured database must not make an invalid demo token appear authenticated.
    if (!this.db.configured()) throw new UnauthorizedException('登录已失效，请重新登录');
    if (staffIdentityEnabled()) {
      return wechatPrincipalByHash(this.db, process.env.WECHAT_APP_ID || '', tokenHash);
    }
    const result = await this.db.query<{ id: string; identity: Identity; role: Role }>(
      `SELECT u.id,u.identity,s.role FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id
       WHERE s.token_hash=$1 AND s.expires_at>${this.db.dialect === 'mysql' ? 'UTC_TIMESTAMP(3)' : 'now()'} AND u.appid=$2`, [tokenHash, process.env.WECHAT_APP_ID || '']);
    const row = result.rows[0];
    if (!row || !validIdentity(row.identity) || !row.identity.enabled || !row.identity.roles.includes(row.role)) throw new UnauthorizedException('登录已失效，请重新登录');
    return { identity: { ...row.identity, id: row.id }, role: row.role, demo: false, tokenHash };
  }
  profile(p: Principal) {
    const u = p.identity;
    const details = accountProfile(u.userProfile);
    return { ...this.phones.summary(p), nickname: details.nickname, avatarUrl: details.avatarUrl, profileVersion: details.version,
      id: u.id, name: u.name, role: p.role, roleName: roleNames[p.role], roles: u.roles.map(role => ({ role, name: roleNames[role] })),
      demo: p.demo, merchantApproved: u.merchantApproved, scope: p.role === 'USER' ? '仅本人资料与订单' : p.role === 'MERCHANT' ? '仅所属商家数据' : p.role === 'DRIVER' ? '仅本人获派任务' : '按管理员权限分组授权' };
  }
  async saveProfile(p: Principal, body: unknown) {
    if (p.demo) {
      const user = this.demoUsers.get(p.identity.id);
      if (!user?.enabled) throw new UnauthorizedException('登录已失效');
      user.userProfile = updateAccountProfile(user.userProfile, body);
      return this.profile({ ...p, identity: user });
    }
    await this.db.transaction(async tx => {
      const appid = process.env.WECHAT_APP_ID || '';
      const now = this.db.dialect === 'mysql' ? 'UTC_TIMESTAMP(3)' : 'now()';
      const row = (await tx.query<{ identity: Identity }>(
        `SELECT u.identity FROM auth_users u JOIN auth_sessions s ON s.user_id=u.id
         WHERE u.id=$1 AND u.appid=$2 AND s.token_hash=$3 AND s.expires_at>${now} FOR UPDATE`,
        [p.identity.id, appid, p.tokenHash],
      )).rows[0];
      if (!row || !validIdentity(row.identity) || !row.identity.enabled) {
        throw new UnauthorizedException('登录已失效');
      }
      const userProfile = updateAccountProfile(row.identity.userProfile, body);
      // Read the latest locked identity; never overwrite roles/grants from the authenticated snapshot.
      await tx.query('UPDATE auth_users SET identity=$1 WHERE id=$2 AND appid=$3', [
        JSON.stringify({ ...row.identity, userProfile }), p.identity.id, appid,
      ]);
    });
  }
  async switchRole(p: Principal, role: unknown) {
    if (typeof role !== 'string' || !p.identity.roles.includes(role as Role)) throw new ForbiddenException('该账号没有此身份');
    if (p.demo) this.sessions.get(p.tokenHash)!.role = role as Role;
    else await this.db.query('UPDATE auth_sessions SET role=$1 WHERE token_hash=$2', [role, p.tokenHash]);
    if (!p.demo && staffIdentityEnabled()) {
      return this.profile(await wechatPrincipalByHash(this.db, process.env.WECHAT_APP_ID || '', p.tokenHash));
    }
    return this.profile({ ...p, role: role as Role });
  }
  async logout(p: Principal) {
    if (p.demo) this.sessions.delete(p.tokenHash);
    else await this.db.query('DELETE FROM auth_sessions WHERE token_hash=$1', [p.tokenHash]);
    return { ok: true };
  }
}
