import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { Identity, Principal } from './access.js';
import { accountProfile } from './account-profile.js';
import type { DatabaseService, SqlExecutor } from './database.service.js';
import { openAccountPhone, sealAccountPhone } from './account-phone-crypto.js';
import { travellerKeyConfigured } from './traveller-crypto.js';
import { WechatOpenApi, WechatOpenApiError } from './wechat-openapi.js';
const demoPhone = () => '138' + '0'.repeat(8);
const validPhone = (value: unknown): value is string => typeof value === 'string' && /^1[3-9]\d{9}$/.test(value);
function phoneResult(phone: string) {
  return { phone, phoneMasked: phone.slice(0, 3) + '****' + phone.slice(-4) };
}
export class AccountPhone {
  private readonly demoBound = new Set<string>();
  private client?: WechatOpenApi;
  constructor(private readonly db: DatabaseService, private readonly demoUsers: Map<string, Identity>) { }
  private requireUser(p: Principal) {
    if (p.role !== 'USER' || !p.identity.enabled || !p.identity.roles.includes('USER') || p.staff?.source === 'WEB_STAFF') {
      throw new ForbiddenException('仅乘客本人可绑定或读取手机号');
    }
  }
  private async transaction<T>(operation: (tx: SqlExecutor) => Promise<T>) {
    try {
      return await this.db.transaction(operation);
    }
    catch (error) {
      if (error instanceof UnauthorizedException || error instanceof NotFoundException)
        throw error;
      throw new ServiceUnavailableException('手机号服务暂不可用，请稍后重试');
    }
  }
  private async locked(tx: SqlExecutor, p: Principal, appid: string) {
    const now = this.db.dialect === 'mysql' ? 'UTC_TIMESTAMP(3)' : 'now()';
    const row = (await tx.query<{
      identity: Identity;
    }>(`SELECT u.identity FROM auth_users u JOIN auth_sessions s ON s.user_id=u.id
   WHERE u.id=$1 AND u.appid=$2 AND s.token_hash=$3 AND s.role='USER'
   AND s.expires_at>${now} FOR UPDATE`, [p.identity.id, appid, p.tokenHash])).rows[0];
    if (!row?.identity.enabled || !row.identity.roles.includes('USER')) {
      throw new UnauthorizedException('登录已失效，请重新登录');
    }
    return row.identity;
  }
  private read(user: Identity, appid: string) {
    const encrypted = user.userProfile?.encryptedPhone;
    if (!encrypted)
      throw new NotFoundException('尚未绑定手机号');
    return phoneResult(openAccountPhone(encrypted, appid, user.id));
  }
  summary(p: Principal) {
    const hasBoundPhone = p.demo ? this.demoBound.has(p.identity.id) : !!p.identity.userProfile?.encryptedPhone;
    if (!hasBoundPhone)
      return { hasBoundPhone: false, phoneMasked: '' };
    try {
      return { hasBoundPhone: true, phoneMasked: p.demo ? phoneResult(demoPhone()).phoneMasked
          : this.read(p.identity, process.env.WECHAT_APP_ID || '').phoneMasked };
    }
    catch {
      // A missing key must not break login or disclose encrypted account data.
      return { hasBoundPhone: true, phoneMasked: '' };
    }
  }
  async bound(p: Principal) {
    this.requireUser(p);
    if (p.demo) {
      if (!this.demoUsers.get(p.identity.id)?.enabled)
        throw new UnauthorizedException('登录已失效');
      if (!this.demoBound.has(p.identity.id))
        throw new NotFoundException('尚未绑定手机号');
      return phoneResult(demoPhone());
    }
    const appid = process.env.WECHAT_APP_ID || '';
    return this.transaction(async (tx) => this.read({ ...await this.locked(tx, p, appid), id: p.identity.id }, appid));
  }
  async bind(p: Principal, body: unknown) {
    this.requireUser(p);
    const input = body as {
      phoneCode?: unknown;
    } | null;
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => key !== 'phoneCode') || typeof input.phoneCode !== 'string'
      || !input.phoneCode.trim() || input.phoneCode.length > 512 || /[\u0000-\u0020\u007f]/.test(input.phoneCode)) {
      throw new BadRequestException('请重新点击微信手机号授权');
    }
    if (p.demo) {
      if (!this.demoUsers.get(p.identity.id)?.enabled)
        throw new UnauthorizedException('登录已失效');
      this.demoBound.add(p.identity.id);
      return phoneResult(demoPhone());
    }
    if (!travellerKeyConfigured())
      throw new ServiceUnavailableException('手机号加密配置尚未就绪');
    const appid = process.env.WECHAT_APP_ID || '';
    await this.transaction(tx => this.locked(tx, p, appid));
    let phone: string;
    try {
      const mode = process.env.WECHAT_PHONE_API_MODE ?? 'direct';
      if (!['direct', 'cloudrun'].includes(mode) || (mode === 'cloudrun' && !process.env.CBR_ENV_ID)) {
        throw new WechatOpenApiError('CONFIG', 'CONFIG');
      }
      this.client ??= new WechatOpenApi({ appid, secret: process.env.WECHAT_APP_SECRET || '',
        phoneMode: mode as 'direct' | 'cloudrun' });
      phone = await this.client.phoneNumber(input.phoneCode);
      if (!validPhone(phone))
        throw new WechatOpenApiError('PHONE', 'PROTOCOL');
    }
    catch (error) {
      const diagnostic = error instanceof WechatOpenApiError
        ? `${error.stage}/${error.category}${error.code === undefined ? '' : '/' + error.code}` : 'UNKNOWN';
      if (error instanceof WechatOpenApiError && error.stage === 'PHONE' && error.category === 'WECHAT') {
        throw new BadRequestException(`微信手机号验证失败（${diagnostic}），请重新授权`);
      }
      throw new ServiceUnavailableException(`微信手机号验证暂不可用（${diagnostic}）`);
    }
    const encryptedPhone = sealAccountPhone(phone, appid, p.identity.id);
    await this.transaction(async (tx) => {
      const user = await this.locked(tx, p, appid);
      const previous = accountProfile(user.userProfile);
      const userProfile = { ...previous, encryptedPhone, version: previous.version + 1 };
      await tx.query('UPDATE auth_users SET identity=$1 WHERE id=$2 AND appid=$3', [JSON.stringify({ ...user, userProfile }), p.identity.id, appid]);
    });
    return phoneResult(phone);
  }
}
