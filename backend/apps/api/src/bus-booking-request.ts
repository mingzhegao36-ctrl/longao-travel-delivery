import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { SqlExecutor } from './database.service.js';

export interface CloudOrderRow {
  id: string;
  owner_id: string;
  body: string;
  state: string;
  deadline_ms: number;
  created_ms: number;
  payload_hash: string;
}

export const bookingRequestEnded = 'BOOKING_REQUEST_ENDED';

export function bookingRequestMarker(owner: string, requestKey: string) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestKey)) {
    throw new BadRequestException('提交标识无效');
  }
  // An event may precede any order. Keep its indexed ID outside the order UUID namespace.
  const hash = createHash('sha256').update(JSON.stringify([owner, requestKey])).digest('hex');
  return 'req-' + hash.slice(0, 32);
}

export async function cloudBookingRequest(tx: SqlExecutor, appid: string, owner: string, key: string, end = false) {
  const marker = bookingRequestMarker(owner, key);
  const row = (await tx.query<CloudOrderRow>(
    'SELECT * FROM cloud_bus_orders WHERE appid=$1 AND owner_id=$2 AND request_key=$3', [appid, owner, key],
  )).rows[0];
  if (row) return { row, ended: false };
  const event = await tx.query(
    `SELECT 1 FROM cloud_bus_events
      WHERE appid=$1 AND order_id=$2 AND actor_id=$3 AND action=$4 LIMIT 1`,
    [appid, marker, owner, bookingRequestEnded],
  );
  if (event.rows.length) return { row: null, ended: true };
  // Mutating callers already hold the same catalog -> owner lock as create().
  if (end) {
    await tx.query(
      'INSERT INTO cloud_bus_events(appid,order_id,actor_id,action) VALUES($1,$2,$3,$4)',
      [appid, marker, owner, bookingRequestEnded],
    );
  }
  return { row: null, ended: end };
}
