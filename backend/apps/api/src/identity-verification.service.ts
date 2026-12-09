import { classifyIdentityResult } from './identity-arrears.js';
import { reserveIdentityBudget } from './identity-budget.js';
import {
  BadRequestException, ConflictException, Inject, Injectable,
  NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { CloudTravellersService } from './cloud-travellers.service.js';
import { DatabaseService } from './database.service.js';
import { identityDay, identityHash, identityLimits, validateIdentityNumber } from './identity-policy.js';
import { latestIdentity, publicIdentity, type IdentityRow } from './identity-verification-store.js';
import { TencentIdentityClient } from './tencent-identity-client.js';
import type { Traveller } from './travellers.service.js';

interface VerificationInput {
  requestKey: string;
  version: number;
  retryUnknown: boolean;
  bookingKey: unknown;
}

function verificationInput(input: unknown): VerificationInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('请确认核验授权');
  }
  const data = input as Record<string, unknown>;
  if (data.consent !== 'IDENTITY_V1' || typeof data.requestKey !== 'string'
    || !/^[A-Za-z0-9_-]{16,36}$/.test(data.requestKey)
    || !Number.isSafeInteger(data.version) || Number(data.version) < 1) {
    throw new BadRequestException('请确认核验授权并刷新乘客资料');
  }
  return { requestKey: data.requestKey, bookingKey: data.bookingKey, version: Number(data.version), retryUnknown: data.retryUnknown === true };
}

@Injectable()
export class IdentityVerificationService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(CloudTravellersService) private readonly travellers: CloudTravellersService,
    @Inject(TencentIdentityClient) private readonly provider: TencentIdentityClient,
  ) {}

  private appid() {
    if (this.db.dialect !== 'mysql' || process.env.TRAVELLER_STORE !== 'mysql' || !process.env.WECHAT_APP_ID) {
      throw new ServiceUnavailableException('联网核验仅在云端乘客模式提供，本地演示不会收费调用');
    }
    return process.env.WECHAT_APP_ID;
  }

  async list(owner: string) {
    const appid = this.appid();
    return this.db.transaction(tx => this.travellers.withOwner(tx, appid, owner, async (_tx, _appid, people) => {
      const statuses = [];
      for (const person of people) {
        const status = person.documentType === 'CN_ID'
          ? publicIdentity(await latestIdentity(tx, appid, owner, person))
          : { state: 'UNSUPPORTED', retryUnknown: false };
        statuses.push({ id: person.id, version: person.version, ...status });
      }
      return { statuses, mode: 'TENCENT_TWO_ELEMENT', enabled: process.env.IDENTITY_VERIFICATION_ENABLED === 'true' };
    }));
  }

  async verify(owner: string, id: string, input: unknown) {
    const appid = this.appid();
    const data = verificationInput(input);
    const limits = identityLimits();
    const reserved = await this.db.transaction(tx =>
      this.travellers.withOwner(tx, appid, owner, async (_tx, _appid, people) => {
        const person = people.find(item => item.id === id);
        if (!person) throw new NotFoundException('乘客不存在或无权访问');
        if (person.version !== data.version) throw new ConflictException('乘客资料已更新，请刷新后核验');
        if (person.documentType !== 'CN_ID') throw new BadRequestException('此证件暂不支持二要素核验');
        validateIdentityNumber(person.documentNumber);
        const hash = identityHash(appid, owner, person);
        const prior = (await tx.query<IdentityRow>(
          'SELECT * FROM cloud_identity_verifications WHERE appid=$1 AND owner_id=$2 AND request_key=$3',
          [appid, owner, data.requestKey],
        )).rows[0];
        if (prior) {
          if (prior.identity_hash !== hash || prior.traveller_id !== id || prior.traveller_version !== data.version) {
            throw new ConflictException('核验请求标识已用于其他资料');
          }
          return { row: prior };
        }
        const latest = await latestIdentity(tx, appid, owner, person);
        const current = publicIdentity(latest);
        const now = Date.now();
        if (latest && ['MATCHED', 'PENDING'].includes(current.state)) return { row: latest };
        if (latest && ['MISMATCH', 'INVALID'].includes(current.state)
          && now - Number(latest.started_ms) < limits.cooldownMs) return { row: latest };
        if (latest && current.state === 'UNKNOWN' && !data.retryUnknown) return { row: latest };
        this.provider.assertConfigured();
        const day = identityDay(now);
        await reserveIdentityBudget(tx, appid, owner, day, now, limits);
        const row: IdentityRow = {
          request_key: data.requestKey, traveller_id: id, traveller_version: data.version,
          identity_hash: hash, state: 'PENDING', started_ms: now, completed_ms: null, expires_ms: null,
        };
        await tx.query(
          `INSERT INTO cloud_identity_verifications
           (appid,owner_id,request_key,traveller_id,traveller_version,identity_hash,state,budget_day,started_ms)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [appid, owner, data.requestKey, id, data.version, hash, row.state, day, now],
        );
        return { row, person };
      }),
    );
    // The attempt and quota are committed before the first external request.
    // A crashed worker leaves PENDING/UNKNOWN, never an automatically retried request.
    if (!reserved.person) return publicIdentity(reserved.row);
    const result = await this.provider.verify(reserved.person.name, reserved.person.documentNumber)
      .catch(() => ({ state: 'UNKNOWN' as const, errorCategory: 'CALL_INTERRUPTED', providerRequestId: undefined }));
    await this.complete(appid, owner, reserved.row, reserved.person, result, limits.cacheMs, data.bookingKey);
    return this.currentStatus(appid, owner, id);
  }

  private async complete(
    appid: string, owner: string, attempt: IdentityRow, person: Traveller,
    result: Awaited<ReturnType<TencentIdentityClient['verify']>>, cacheMs: number, bookingKey: unknown,
  ) {
    await this.db.transaction(tx => this.travellers.withOwner(tx, appid, owner, async (_tx, _appid, people) => {
      const current = people.find(item => item.id === person.id);
      const unchanged = current?.version === person.version && identityHash(appid, owner, current) === attempt.identity_hash;
      const completed = Date.now();
      result = await classifyIdentityResult(tx, appid, owner, attempt.identity_hash, result, bookingKey);
      const state = unchanged ? result.state : 'UNKNOWN';
      await tx.query(
        `UPDATE cloud_identity_verifications
         SET state=$1,provider_request_id=$2,error_category=$3,completed_ms=$4,expires_ms=$5
         WHERE appid=$6 AND owner_id=$7 AND request_key=$8 AND state='PENDING'`,
        [state, result.providerRequestId || null, unchanged ? result.errorCategory || null : 'STALE_PROFILE',
          completed, state === 'MATCHED' ? completed + cacheMs : null, appid, owner, attempt.request_key],
      );
    }));
  }

  private async currentStatus(appid: string, owner: string, id: string) {
    return this.db.transaction(tx => this.travellers.withOwner(tx, appid, owner, async (_tx, _appid, people) => {
      const person = people.find(item => item.id === id);
      if (!person) throw new NotFoundException('乘客资料已删除');
      return publicIdentity(await latestIdentity(tx, appid, owner, person));
    }));
  }
}
