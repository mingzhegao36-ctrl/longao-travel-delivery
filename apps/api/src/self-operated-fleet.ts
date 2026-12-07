import { ConflictException } from '@nestjs/common';
import type { Identity } from './access.js';
import type { SqlExecutor } from './database.service.js';
import { staffRecord } from './staff-store.js';
import { webAdminGrants } from './web-admin-access.js';

// An organization discriminator, never a fabricated merchant/user account.
export const SELF_OPERATED_FLEET = 'longao-self-operated';
export const SELF_OPERATED_NAME = '龙奥自营车队';
const verifiedDrivers = new WeakSet<Identity>();

export async function requireSelfOperatedIssuer(tx: SqlExecutor, appid: string, staffId: string, lock = false) {
  const member = await staffRecord(tx, appid, staffId, lock);
  const grants = await webAdminGrants(tx, appid, staffId, lock);
  if (member.status !== 'ACTIVE' || member.person_verified_at_ms === null
    || !grants.some(grant => grant.permission === 'admin.checkin.configure')) {
    throw new ConflictException('自营车队管理员资格已变化，请重新签发邀请');
  }
}

export async function verifySelfOperatedDrivers(tx: SqlExecutor, appid: string, users: Identity[], lock = false) {
  const candidates = users.filter(user => user.fleetKind === 'SELF_OPERATED'
    && user.merchantId === SELF_OPERATED_FLEET);
  for (let offset = 0; offset < candidates.length; offset += 200) {
    const batch = candidates.slice(offset, offset + 200);
    const markers = batch.map((_, index) => '$' + (index + 3)).join(',');
    const { rows } = await tx.query<{ claimed_by: string }>(
      `SELECT claimed_by FROM driver_carrier_invitations
       WHERE appid=$1 AND merchant_id=$2 AND carrier_account=issued_by
         AND claimed_ms IS NOT NULL AND claimed_by IN (${markers})`
        + (lock ? ' FOR UPDATE' : ''), [appid, SELF_OPERATED_FLEET, ...batch.map(user => user.id)],
    );
    const verified = new Set(rows.map(row => row.claimed_by));
    for (const user of batch) if (verified.has(user.id)) verifiedDrivers.add(user);
  }
  return users;
}

export function isSelfOperatedDriver(user: Identity) {
  return user.fleetKind === 'SELF_OPERATED' && user.merchantId === SELF_OPERATED_FLEET
    && verifiedDrivers.has(user);
}
