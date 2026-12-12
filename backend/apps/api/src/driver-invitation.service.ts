import { BadRequestException, ConflictException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseService, type SqlExecutor } from './database.service.js';
import { AuthService } from './auth.service.js';
import { config, type AdminRequest } from './admin-http.js';
import { session, audit } from './admin-session.js';
import { requireBusiness } from './admin-business-policy.js';
import { isApprovedCarrier, loadCloudIdentities, loadCloudIdentity, validIdentity } from './cloud-checkin-identity.js';
import { SELF_OPERATED_FLEET, SELF_OPERATED_NAME, requireSelfOperatedIssuer } from './self-operated-fleet.js';
import { staffLink } from './staff-store.js';
import { record } from './cloud-money-validation.js';
import { sealAccountPhone } from './account-phone-crypto.js';
import { travellerKeyConfigured } from './traveller-crypto.js';
import { WechatOpenApi, WechatOpenApiError } from './wechat-openapi.js';

interface Invite {
  phone_hash: string;
  carrier_account: string;
  merchant_id: string;
  issued_by: string;
  expires_ms: number;
  claimed_by: string | null;
}
function hash(kind: string, value: string) {
  const c = config();
  return createHmac('sha256', c.secret).update(JSON.stringify(['driver-invite-v1', c.appid, kind, value])).digest('hex');
}
function lifetime() {
  const hours = Number(process.env.DRIVER_INVITE_HOURS ?? 24);
  if (!Number.isSafeInteger(hours) || hours < 1 || hours > 168) throw new ServiceUnavailableException('邀请有效期配置无效');
  return hours * 3600000;
}
@Injectable()
export class DriverInvitationService {
  private client?: WechatOpenApi;
  constructor(private readonly db: DatabaseService, private readonly auth: AuthService) {}

  private async admin(tx: SqlExecutor, req: AdminRequest, write = false) {
    const principal = (await session(tx, req, write, false, write)).principal;
    requireBusiness(principal, ['admin.checkin.configure']);
    return principal;
  }

  async authorizeManagement(req: AdminRequest) {
    await this.admin(this.db, req, true);
  }

  async carriers(req: AdminRequest) {
    await this.admin(this.db, req);
    const accounts = await loadCloudIdentities(this.db, config().appid);
    return accounts.filter(isApprovedCarrier).map(u => ({ id: u.id, name: u.userProfile?.nickname || u.name }));
  }

  async issue(req: AdminRequest, body: unknown) {
    const input = record(body);
    const selfOperated = input.operatorKind === 'SELF_OPERATED';
    if (input.operatorKind !== undefined && !selfOperated) throw new BadRequestException('车队类型无效');
    if (selfOperated && input.carrierAccount !== undefined) throw new BadRequestException('自营司机不需要选择商家账号');
    if (typeof input.phone !== 'string' || !/^1[3-9]\d{9}$/.test(input.phone)
      || (!selfOperated && (typeof input.carrierAccount !== 'string' || input.carrierAccount.length !== 36))) {
      throw new BadRequestException('请填写有效司机手机号并选择车队');
    }
    const phoneHash = hash('phone', input.phone);
    const accountId = input.carrierAccount as string;
    const appid = config().appid;
    return this.db.transaction(async tx => {
      const principal = await this.admin(tx, req, true);
      if (selfOperated) await requireSelfOperatedIssuer(tx, appid, principal.staff!.staffId, true);
      const carrier = selfOperated ? undefined : await loadCloudIdentity(tx, appid, accountId, true);
      if (!selfOperated && (!carrier || !isApprovedCarrier(carrier))) throw new ConflictException('承运商未通过审核或已停用');
      const carrierId = selfOperated ? principal.staff!.staffId : carrier!.id;
      const merchantId = selfOperated ? SELF_OPERATED_FLEET : carrier!.merchantId;
      const code = randomBytes(12).toString('hex').toUpperCase();
      const expires = Date.now() + lifetime();
      const params = [appid, phoneHash, hash('code', code), carrierId, merchantId, principal.staff!.staffId, expires];
      await tx.query(
        `INSERT INTO driver_carrier_invitations
          (appid,phone_hash,code_hash,carrier_account,merchant_id,issued_by,expires_ms)
         VALUES($1,$2,$3,$4,$5,$6,$7) ON DUPLICATE KEY UPDATE appid=appid`, params,
      );
      const row = (await tx.query<Invite>(
        'SELECT claimed_by FROM driver_carrier_invitations WHERE appid=$1 AND phone_hash=$2 FOR UPDATE', params.slice(0, 2),
      )).rows[0];
      if (!row || row.claimed_by) throw new ConflictException('该手机号已绑定司机');
      await tx.query(
        `UPDATE driver_carrier_invitations SET code_hash=$3,carrier_account=$4,merchant_id=$5,issued_by=$6,expires_ms=$7
         WHERE appid=$1 AND phone_hash=$2`, params,
      );
      await audit(tx, principal, 'driver.invite.issue', carrierId, selfOperated ? '签发自营司机邀请' : '签发司机邀请');
      return { code, expiresAt: new Date(expires).toISOString() };
    });
  }

  async claim(header: string | undefined, body: unknown) {
    const p = await this.auth.authenticate(header);
    if (p.demo || !['USER', 'ADMIN'].includes(p.role)) {
      throw new ForbiddenException('请使用本人微信用户账号绑定');
    }
    const input = record(body);
    if (typeof input.inviteCode !== 'string' || !/^[A-Fa-f0-9]{24}$/.test(input.inviteCode)
      || typeof input.phoneCode !== 'string' || !input.phoneCode.trim() || input.phoneCode.length > 512) {
      throw new BadRequestException('请填写有效邀请码并授权手机号');
    }
    const appid = config().appid;
    const args = [appid, hash('code', input.inviteCode.toUpperCase())];
    const lookup = async (tx: SqlExecutor, lock = false) => {
      const row = (await tx.query<Invite>(
        'SELECT phone_hash,carrier_account,merchant_id,issued_by,expires_ms,claimed_by FROM driver_carrier_invitations'
          + ' WHERE appid=$1 AND code_hash=$2' + (lock ? ' FOR UPDATE' : ''), args,
      )).rows[0];
      if (!row || row.claimed_by || Number(row.expires_ms) <= Date.now()) throw new ConflictException('邀请码无效、已使用或已过期');
      return row;
    };
    const candidate = await lookup(this.db);
    if (p.role === 'ADMIN' && candidate.merchant_id !== SELF_OPERATED_FLEET) {
      throw new ForbiddenException('管理员仅可通过自营车队邀请兼任司机');
    }
    let verified: string;
    try {
      const phoneMode = process.env.WECHAT_PHONE_API_MODE ?? 'direct';
      if (!['direct', 'cloudrun'].includes(phoneMode)
        || (phoneMode === 'cloudrun' && !process.env.CBR_ENV_ID)) {
        throw new WechatOpenApiError('CONFIG', 'CONFIG');
      }
      this.client ??= new WechatOpenApi({
        appid,
        secret: process.env.WECHAT_APP_SECRET || '',
        phoneMode: phoneMode as 'direct' | 'cloudrun',
      });
      verified = await this.client.phoneNumber(input.phoneCode);
    } catch (error) {
      // Only our sanitized stage/category/numeric code may reach the client.
      // Never expose provider bodies, phone codes, URLs, tokens or transport causes.
      const diagnostic = error instanceof WechatOpenApiError
        ? `${error.stage}/${error.category}${error.code === undefined ? '' : '/' + error.code}`
        : 'UNKNOWN';
      if (error instanceof WechatOpenApiError && error.stage === 'PHONE' && error.category === 'WECHAT') {
        throw new BadRequestException(`微信手机号验证失败（${diagnostic}），请联系管理员核对`);
      }
      throw new ServiceUnavailableException(`微信手机号验证暂不可用（${diagnostic}）`);
    }
    const phoneHash = hash('phone', verified);
    return this.db.transaction(async tx => {
      // Issuing and claiming acquire carrier and invitation locks in the same order.
      const selfOperated = candidate.merchant_id === SELF_OPERATED_FLEET;
      if (selfOperated) await requireSelfOperatedIssuer(tx, appid, candidate.issued_by, true);
      const carrier = selfOperated ? undefined : await loadCloudIdentity(tx, appid, candidate.carrier_account, true);
      const invite = await lookup(tx, true);
      if (invite.phone_hash !== phoneHash) throw new ForbiddenException('微信验证的手机号与邀请不一致');
      if (invite.carrier_account !== candidate.carrier_account || invite.merchant_id !== candidate.merchant_id
        || (selfOperated ? invite.carrier_account !== invite.issued_by || invite.issued_by !== candidate.issued_by
          : !carrier || carrier.id !== invite.carrier_account || !isApprovedCarrier(carrier) || carrier.merchantId !== invite.merchant_id)) {
        throw new ConflictException('承运商资格已变化，请联系管理员');
      }
      const user = (await tx.query<{ identity: unknown }>(
        `SELECT u.identity FROM auth_users u JOIN auth_sessions s ON s.user_id=u.id
         WHERE u.appid=$1 AND u.id=$2 AND s.token_hash=$3 AND s.role=$4 AND s.expires_at>UTC_TIMESTAMP(3) FOR UPDATE`,
        [appid, p.identity.id, p.tokenHash, p.role],
      )).rows[0]?.identity;
      const eligibleRoles = validIdentity(user) && user.roles.includes('USER')
        && (user.roles.length === 1 || (selfOperated && user.roles.length === 2 && user.roles.includes('ADMIN')));
      if (!validIdentity(user) || !user.enabled || !eligibleRoles
        || user.driverId || user.merchantId || await staffLink(tx, appid, p.identity.id, true)) {
        throw new ConflictException('该账号已有身份安排或会话已变化');
      }
      const identity = { ...user, ...(selfOperated ? { fleetKind: 'SELF_OPERATED' } : {}), roles: [...user.roles, 'DRIVER'], merchantId: invite.merchant_id,
        driverId: randomUUID(), permissions: [...new Set([...user.permissions, 'driver.tasks'])] };
      if (!user.userProfile?.encryptedPhone && travellerKeyConfigured()) {
        const profile = user.userProfile;
        identity.userProfile = {
          ...profile,
          nickname: profile?.nickname ?? '',
          avatarUrl: profile?.avatarUrl ?? '',
          version: profile && Number.isSafeInteger(profile.version) && profile.version > 0 ? profile.version : 1,
          encryptedPhone: sealAccountPhone(verified, appid, p.identity.id),
        };
      }
      await tx.query('UPDATE auth_users SET identity=$1 WHERE appid=$2 AND id=$3', [JSON.stringify(identity), appid, p.identity.id]);
      await tx.query('UPDATE driver_carrier_invitations SET claimed_by=$3,claimed_ms=$4 WHERE appid=$1 AND code_hash=$2',
        [...args, p.identity.id, Date.now()]);
      return { bound: true, carrierName: selfOperated ? SELF_OPERATED_NAME : carrier!.userProfile?.nickname || carrier!.name };
    });
  }
}
