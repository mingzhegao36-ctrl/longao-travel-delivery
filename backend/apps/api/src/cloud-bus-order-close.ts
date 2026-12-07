import { ConflictException } from '@nestjs/common';
import type { SqlExecutor } from './database.service.js';
import type { CloudOrder } from './cloud-bus-order-types.js';
import { sealTraveller } from './traveller-crypto.js';
import { refreshBusOwnerLock } from './cloud-bus-owner-lock.js';

// Only the never-opened branch can close without trusted payment evidence.
export async function closeUnpaidOrder(tx: SqlExecutor, appid: string, o: CloudOrder, reason: 'CANCEL' | 'EXPIRE') {
  if (o.status !== 'SUBMITTED') return o;
  if (o.paymentMode !== 'NOT_CONNECTED' || o.paymentStatus !== 'NOT_OPEN' || o.inventoryStatus !== 'HELD') {
    throw new ConflictException('支付结果未明，保留库存并转人工核对');
  }
  const reservations = (await tx.query<{from_id: string; to_id: string; seats: number; state: string}>(
    'SELECT from_id,to_id,seats,state FROM cloud_bus_reservations WHERE appid=$1 AND order_id=$2', [appid, o.id],
  )).rows;
  if (reservations.length !== o.reservation.segments.length || o.reservation.segments.some(s =>
    !reservations.some(r => r.from_id === s.fromId && r.to_id === s.toId && r.seats === o.reservation.seats && r.state === 'HELD'))) {
    throw new ConflictException('原预留不完整，请人工核对');
  }
  o.status = reason === 'CANCEL' ? 'CANCELLED' : 'EXPIRED';
  o.closeReason = reason;
  o.closeEvidence = 'NEVER_OPENED';
  o.paymentStatus = 'CLOSED';
  o.inventoryStatus = 'RELEASED';
  await tx.query("UPDATE cloud_bus_reservations SET state='RELEASED' WHERE appid=$1 AND order_id=$2 AND state='HELD'", [appid, o.id]);
  const body = sealTraveller(o, JSON.stringify(['bus-order-v1', appid, o.ownerId, o.id, o.status]));
  await tx.query('UPDATE cloud_bus_orders SET state=$1,body=$2 WHERE appid=$3 AND id=$4', [o.status, body, appid, o.id]);
  await refreshBusOwnerLock(tx, appid, o.ownerId);
  await tx.query('INSERT INTO cloud_bus_events(appid,order_id,actor_id,action) VALUES($1,$2,$3,$4)',
    [appid, o.id, o.ownerId, 'CLOSED_NEVER_OPENED_' + reason]);
  return o;
}
