import type { SupportTicket } from './cloud-support.service.js';
import type { SqlExecutor } from './database.service.js';
import { openTraveller } from './traveller-crypto.js';

export async function readSupportTicketsByOwner(tx: SqlExecutor, appid: string, ownerId: string) {
  const { rows } = await tx.query<{ id: string; body: string; owner_id: string }>(
    'SELECT id,owner_id,body FROM cloud_support_tickets WHERE appid=$1 AND owner_id=$2', [appid, ownerId],
  );
  return rows.map(row => {
    const aad = JSON.stringify(['support-v1', appid, ownerId, row.id]);
    const { subject, orderId, state, updatedAt } = openTraveller(row.body, aad) as SupportTicket;
    return { id: row.id, subject, orderId, state, updatedAt };
  });
}
