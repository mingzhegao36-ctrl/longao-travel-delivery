import { bookingEvidence, manualSaleEnabled } from './identity-arrears.js';
import { validateIdentityNumber } from './identity-policy.js';
import { ConflictException } from '@nestjs/common';
import type { SqlExecutor } from './database.service.js';
import { identityHash, type IdentityState } from './identity-policy.js';
import type { Traveller } from './travellers.service.js';

export interface IdentityRow {
  request_key: string;
  traveller_id: string;
  traveller_version: number;
  identity_hash: string;
  state: IdentityState;
  error_category?: string;
  provider_request_id?: string;
  started_ms: number;
  completed_ms: number | null;
  expires_ms: number | null;
}

export async function latestIdentity(tx: SqlExecutor, appid: string, owner: string, person: Traveller, lock = false) {
  return (await tx.query<IdentityRow>(
    `SELECT * FROM cloud_identity_verifications
     WHERE appid=$1 AND owner_id=$2 AND identity_hash=$3
     ORDER BY started_ms DESC,request_key DESC LIMIT 1` + (lock ? ' FOR SHARE' : ''),
    [appid, owner, identityHash(appid, owner, person)],
  )).rows[0];
}

export function publicIdentity(row?: IdentityRow, now = Date.now()) {
  if (!row) return { state: 'UNVERIFIED', retryUnknown: false };
  let state: string = row.state;
  if (state === 'ARREARS' && (!manualSaleEnabled() || !row.provider_request_id)) state = 'UNAVAILABLE';
  if (state === 'MATCHED' && (!row.expires_ms || Number(row.expires_ms) <= now)) state = 'EXPIRED';
  if (state === 'PENDING' && now - Number(row.started_ms) >= 30000) state = 'UNKNOWN';
  return {
    state,
    retryUnknown: state === 'UNKNOWN',
    verifiedAt: state === 'MATCHED' && row.completed_ms ? new Date(Number(row.completed_ms)).toISOString() : undefined,
  };
}

export async function requireVerifiedPassengers(
  tx: SqlExecutor, appid: string, owner: string, passengers: Traveller[], bookingKey?: unknown, lock = false,
) {
  const manualPassengerIds: string[] = [];
  for (const person of passengers) {
    if (!person.name?.trim() || person.documentType !== 'CN_ID') {
      throw new ConflictException('购票须填写每位乘客的姓名和居民身份证号');
    }
    validateIdentityNumber(person.documentNumber);
    const row = await latestIdentity(tx, appid, owner, person, lock);
    const state = publicIdentity(row).state;
    if (state === 'ARREARS' && row?.error_category && row.error_category === bookingEvidence(bookingKey)
      && Number(row.completed_ms) >= Date.now() - 900000) {
      manualPassengerIds.push(person.id);
    } else if (state === 'ARREARS') {
      throw new ConflictException('请从本次购票页进入管理乘车人，重新核验后返回');
    } else if (state !== 'MATCHED') {
      throw new ConflictException('居民身份证须核验通过才能购票，请到常用乘客完成核验');
    }
  }
  return manualPassengerIds;
}
