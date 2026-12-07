import type { SqlExecutor } from './database.service.js';
import { openTraveller } from './traveller-crypto.js';
import type { Traveller } from './travellers.service.js';

type PersonRow = { id: string; body: string; owner_id: string; version: number; self_locked: number };

export async function readTravellersByOwners(tx: SqlExecutor, appid: string, ownerIds: string[], strict = false) {
  const groups = new Map<string, { people: Traveller[]; locked: boolean; unreadable: number }>();
  if (!ownerIds.length) return groups;
  const slots = ownerIds.map((_, index) => '$' + (index + 2)).join(',');
  const { rows } = await tx.query<PersonRow>(
    `SELECT t.id,t.owner_id,t.version,t.body,l.self_locked FROM cloud_travellers t
     LEFT JOIN cloud_traveller_locks l ON l.appid=t.appid AND l.owner_id=t.owner_id
     WHERE t.appid=$1 AND t.owner_id IN (${slots}) ORDER BY t.id`, [appid, ...ownerIds],
  );
  for (const row of rows) {
    const group = groups.get(row.owner_id) ?? { people: [], locked: !!row.self_locked, unreadable: 0 };
    const aad = JSON.stringify([appid, row.owner_id, row.id, row.version]);
    try {
      group.people.push(openTraveller(row.body, aad) as Traveller);
    } catch (error) {
      if (strict) throw error;
      group.unreadable++;
    }
    groups.set(row.owner_id, group);
  }
  return groups;
}
