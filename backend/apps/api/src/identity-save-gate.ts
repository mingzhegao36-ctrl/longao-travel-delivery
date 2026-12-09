import { classifyIdentityResult } from './identity-arrears.js';
import { BadRequestException, ConflictException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import type { SqlExecutor } from './database.service.js';
import { reserveIdentityBudget } from './identity-budget.js';
import { identityDay, identityHash, identityLimits, validateIdentityNumber, type IdentityResult } from './identity-policy.js';
import { latestIdentity, publicIdentity, type IdentityRow } from './identity-verification-store.js';
import type { TencentIdentityClient } from './tencent-identity-client.js';
import type { Traveller } from './travellers.service.js';

export async function saveAttempt(tx: SqlExecutor, appid: string, owner: string, key: unknown) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,36}$/.test(key)) return undefined;
  return (await tx.query<IdentityRow>(
    'SELECT * FROM cloud_identity_verifications WHERE appid=$1 AND owner_id=$2 AND request_key=$3',
    [appid, owner, key],
  )).rows[0];
}

export function requireSaveMatch(row: IdentityRow) {
  const state = publicIdentity(row).state;
  if (state === 'MATCHED' || state === 'ARREARS') return;
  if (state === 'MISMATCH') throw new BadRequestException('姓名与身份证号不一致，请核对后重试');
  if (state === 'INVALID') throw new BadRequestException('姓名或身份证信息无效，请核对后重试');
  if (state === 'UNAVAILABLE' && ['LimitExceeded', 'RequestLimitExceeded'].includes(row.error_category || '')) {
    throw new HttpException('核验服务限流，请稍后重试', 429);
  }
  if (state === 'UNAVAILABLE' && row.error_category === 'AuthFailure') {
    throw new ServiceUnavailableException('核验服务鉴权失败，请联系客服');
  }
  if (state === 'UNAVAILABLE') throw new ServiceUnavailableException('实名核验服务暂不可用，请稍后重新核验');
  if (state === 'UNKNOWN') throw new ServiceUnavailableException('实名核验结果未明确，请稍后重试');
  throw new ServiceUnavailableException('实名核验暂不可用，请稍后重试');
}

export async function reserveSaveIdentity(
  tx: SqlExecutor, appid: string, owner: string, person: Traveller,
  data: Record<string, unknown>, provider: TencentIdentityClient, prior?: IdentityRow,
) {
  validateIdentityNumber(person.documentNumber);
  const hash = identityHash(appid, owner, person);
  if (prior) {
    if (prior.identity_hash !== hash || prior.traveller_id !== person.id
      || prior.traveller_version !== person.version) {
      throw new ConflictException('核验请求标识已用于其他资料');
    }
    return { row: prior, call: false };
  }
  const latest = await latestIdentity(tx, appid, owner, person);
  const state = publicIdentity(latest).state;
  const limits = identityLimits();
  const now = Date.now();
  if (latest && (state === 'PENDING'
    || (state === 'UNKNOWN' && data.retryUnknown !== true)
    || (['MISMATCH', 'INVALID'].includes(state) && now - Number(latest.started_ms) < limits.cooldownMs))) {
    return { row: latest, call: false };
  }
  const validKey = typeof data.requestKey === 'string' && /^[A-Za-z0-9_-]{16,36}$/.test(data.requestKey);
  // An unchanged, already verified passenger needs no new authorization or paid call.
  if (latest && state === 'MATCHED' && !validKey) return { row: latest, call: false };
  if (!validKey || (state !== 'MATCHED' && data.consent !== 'IDENTITY_V1')) {
    throw new BadRequestException('请确认姓名与身份证核验授权后保存');
  }
  const cached = state === 'MATCHED';
  const day = identityDay(now);
  if (!cached) {
    provider.assertConfigured();
    await reserveIdentityBudget(tx, appid, owner, day, now, limits);
  }
  const row: IdentityRow = {
    request_key: String(data.requestKey), traveller_id: person.id, traveller_version: person.version,
    identity_hash: hash, state: cached ? 'MATCHED' : 'PENDING', started_ms: now,
    completed_ms: cached ? latest!.completed_ms : null, expires_ms: cached ? latest!.expires_ms : null,
  };
  // Cache bindings record save idempotency without counting as paid attempts.
  await tx.query(
    `INSERT INTO cloud_identity_verifications
     (appid,owner_id,request_key,traveller_id,traveller_version,identity_hash,state,budget_day,
      started_ms,completed_ms,expires_ms,error_category)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [appid, owner, row.request_key, person.id, person.version, hash, row.state, day, now,
      row.completed_ms, row.expires_ms, cached ? 'SAVE_CACHE' : null],
  );
  return { row, call: !cached };
}

export async function completeSaveIdentity(
  tx: SqlExecutor, appid: string, owner: string, row: IdentityRow, result: IdentityResult, bookingKey?: unknown,
) {
  result = await classifyIdentityResult(tx, appid, owner, row.identity_hash, result, bookingKey);
  const completed = Date.now();
  await tx.query(
    `UPDATE cloud_identity_verifications
     SET state=$1,provider_request_id=$2,error_category=$3,completed_ms=$4,expires_ms=$5
     WHERE appid=$6 AND owner_id=$7 AND request_key=$8 AND state='PENDING'`,
    [result.state, result.providerRequestId || null, result.errorCategory || null, completed,
      result.state === 'MATCHED' ? completed + identityLimits().cacheMs : null, appid, owner, row.request_key],
  );
}
