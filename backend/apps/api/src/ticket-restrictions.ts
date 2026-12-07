import { ConflictException, NotFoundException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';

// Shared transaction boundary for refund/correction workflows.
export function holdTicket(db:DatabaseSync,ticketId:string,kind:'REFUND_PENDING'|'REFUNDED'|'CORRECTION_PENDING',actorId:string) {
  if(!db.isTransaction)throw new Error('票券限制必须与售后状态同事务保存');
  if(!db.prepare('SELECT 1 FROM bus_tickets WHERE id=?').get(ticketId))throw new NotFoundException('票券不存在');
  if(db.prepare('SELECT 1 FROM bus_checkins WHERE ticket_id=?').get(ticketId))throw new ConflictException('票券已核销，请走已乘车售后处理');
  const before=db.prepare('SELECT kind FROM ticket_restrictions WHERE ticket_id=?').get(ticketId);
  if(before && before.kind!==kind && !(before.kind==='REFUND_PENDING'&&kind==='REFUNDED'))throw new ConflictException('票券已有其他售后限制，不可覆盖');
  db.prepare('INSERT INTO ticket_restrictions VALUES(?,?,?,?) ON CONFLICT(ticket_id) DO UPDATE SET kind=excluded.kind,actor_id=excluded.actor_id,updated_at=excluded.updated_at').run(ticketId,kind,actorId,new Date().toISOString());
}
