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
  started_ms: number;
  completed_ms: number | null;
  expires_ms: number | null;
}

export async function latestIdentity(tx: SqlExecutor, appid: string, owner: string, person: Traveller) {
  return (await tx.query<IdentityRow>(
    `SELECT * FROM cloud_identity_verifications
     WHERE appid=$1 AND owner_id=$2 AND identity_hash=$3
     ORDER BY started_ms DESC,request_key DESC LIMIT 1`,
    [appid, owner, identityHash(appid, owner, person)],
  )).rows[0];
}

export function publicIdentity(row?: IdentityRow, now = Date.now()) {
  if (!row) return { state: 'UNVERIFIED', retryUnknown: false };
  let state: string = row.state;
  if (state === 'MATCHED' && (!row.expires_ms || Number(row.expires_ms) <= now)) state = 'EXPIRED';
  if (state === 'PENDING' && now - Number(row.started_ms) >= 30000) state = 'UNKNOWN';
  return {
    state,
    retryUnknown: state === 'UNKNOWN',
    verifiedAt: state === 'MATCHED' && row.completed_ms ? new Date(Number(row.completed_ms)).toISOString() : undefined,
  };
}

export async function requireVerifiedPassengers(
  tx: SqlExecutor, appid: string, owner: string, passengers: Traveller[],
) {
  for (const person of passengers) {
    if (person.documentType !== 'CN_ID') continue;
    const row = await latestIdentity(tx, appid, owner, person);
    if (publicIdentity(row).state !== 'MATCHED') {
      throw new ConflictException('居民身份证须核验通过才能购票，请到常用乘客完成核验');
    }
  }
}
