import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { Role } from './access.js';
import type { CloudOrder } from './cloud-bus-order-types.js';
import { parseJson, type CloudCheckinReceipt } from './cloud-checkin-policy.js';
import type { CloudTicket } from './cloud-ticket-types.js';
import type { SqlExecutor } from './database.service.js';

export function manualPreview(ticket: CloudTicket, order: CloudOrder, role: Role) {
  if (!ticket.manualIdentityRequired) return {};
  if (role !== 'DRIVER') throw new ForbiddenException('此票须由当班司机查验本人有效身份证件原件');
  const person = order.passengers.find(p => p.id === ticket.passengerId);
  if (!person?.documentNumber || person.documentType !== 'CN_ID') {
    throw new ConflictException('缺少出票时的乘客资料，请联系运营核对');
  }
  return { manualIdentityRequired: true, passengerName: person.name, documentMasked: '****' + person.documentNumber.slice(-4) };
}

interface Rejection {
  requestKey: string;
  payloadHash: string;
  receipt: CloudCheckinReceipt;
}

export async function rejectionByKey(tx: SqlExecutor, appid: string, actor: string, tripId: string, key: string) {
  const row = (await tx.query<{after_json: unknown}>(
    `SELECT after_json FROM cloud_checkin_events WHERE appid=$1 AND trip_id=$2 AND actor_id=$3
     AND kind='ID_MISMATCH' AND JSON_UNQUOTE(JSON_EXTRACT(after_json,'$.requestKey'))=$4 LIMIT 1`,
    [appid, tripId, actor, key],
  )).rows[0];
  return row && parseJson<Rejection>(row.after_json);
}

export async function recordMismatch(tx: SqlExecutor, appid: string, evidence: Rejection) {
  const { tripId, actorId } = evidence.receipt;
  await tx.query(
    `INSERT INTO cloud_checkin_events(appid,trip_id,actor_id,kind,before_json,after_json)
     VALUES($1,$2,$3,'ID_MISMATCH',NULL,$4)`,
    [appid, tripId, actorId, JSON.stringify({ ...evidence, reason: '票、人、证不一致' })],
  );
}
