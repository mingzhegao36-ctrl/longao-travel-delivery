import { createHash } from 'node:crypto';
import type { SqlExecutor } from './database.service.js';
import type { IdentityResult } from './identity-policy.js';

export function manualSaleEnabled() {
  return process.env.IDENTITY_ARREARS_BOOKING_ENABLED === 'true'
    && process.env.IDENTITY_VERIFICATION_ENABLED === 'true'
    && process.env.CLOUD_TICKETING_ENABLED === 'true'
    && process.env.CLOUD_CHECKIN_ENABLED === 'true';
}

export function bookingEvidence(key: unknown) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(key)) return undefined;
  return 'ARREARS:' + createHash('sha256').update(key).digest('hex').slice(0, 36);
}

export async function classifyIdentityResult(
  tx: SqlExecutor, appid: string, owner: string, hash: string, result: IdentityResult, bookingKey: unknown,
): Promise<IdentityResult> {
  if (result.state !== 'ARREARS') return result;
  if (!result.providerRequestId || result.errorCategory !== 'UnauthorizedOperation.Arrears') {
    return { state: 'UNKNOWN', errorCategory: 'INVALID_RESPONSE' };
  }
  const negative = (await tx.query<{state: 'MISMATCH' | 'INVALID'}>(
    `SELECT state FROM cloud_identity_verifications
     WHERE appid=$1 AND owner_id=$2 AND identity_hash=$3 AND state IN ('MISMATCH','INVALID')
     ORDER BY started_ms DESC LIMIT 1 FOR UPDATE`, [appid, owner, hash],
  )).rows[0];
  if (negative) return { ...result, state: negative.state, errorCategory: 'KNOWN_IDENTITY_FAILURE' };
  return { ...result, errorCategory: bookingEvidence(bookingKey) ?? result.errorCategory };
}
