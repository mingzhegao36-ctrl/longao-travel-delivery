import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService, type SqlExecutor } from './database.service.js';
import { fail, object, sha, text, uuid, type AdminRequest } from './admin-http.js';
import { session } from './admin-session.js';
import { requireBusiness } from './admin-business-policy.js';
import { openTraveller, sealTraveller } from './traveller-crypto.js';
import type { Principal } from './access.js';

export interface SupportTicket {
  id: string;
  subject: string;
  orderId: string;
  state: 'OPEN' | 'ANSWERED' | 'CLOSED';
  version: number;
  createdAt: string;
  updatedAt: string;
  replies: { kind: 'USER' | 'STAFF'; body: string; at: string }[];
}
function supportAppid() {
  const value = process.env.WECHAT_APP_ID || '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) fail(503, 'DEPENDENCY_UNAVAILABLE');
  return value;
}
type Actor = { user: Principal } | { web: AdminRequest };
type Row = { id: string; owner_id: string; body: string };
const aad = (appid: string, row: { id: string; owner_id: string }) => JSON.stringify(['support-v1', appid, row.owner_id, row.id]);
const prose = (value: unknown, max: number) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) fail(400, 'INVALID_REQUEST');
  return value.trim();
};

@Injectable()
export class CloudSupportService {
  constructor(private readonly db: DatabaseService) {}

  private async actor(tx: SqlExecutor, actor: Actor, write = false) {
    if ('web' in actor) {
      const p = (await session(tx, actor.web, write, write, write)).principal;
      requireBusiness(p, ['admin.support']);
      return { id: p.staff!.staffId, staff: true };
    }
    const p = actor.user;
    if (p.demo || p.role !== 'USER' || !p.identity.enabled || !p.identity.permissions.includes('own.support')) fail(403, 'PERMISSION_DENIED');
    return { id: p.identity.id, staff: false };
  }

  async list(actor: Actor, after?: string) {
    if (after) uuid(after);
    const p = await this.actor(this.db, actor);
    const values = [supportAppid(), after || '', ...(p.staff ? [] : [p.id])];
    const rows = (await this.db.query<Row>(
      `SELECT id,owner_id,body FROM cloud_support_tickets WHERE appid=$1 AND id>$2
       ${p.staff ? '' : 'AND owner_id=$3'} ORDER BY id LIMIT 31`, values,
    )).rows;
    await this.actor(this.db, actor);
    return { actorId: p.id, items: rows.slice(0, 30).map(row => openTraveller(row.body, aad(supportAppid(), row)) as SupportTicket),
      next: rows.length > 30 ? rows[29]!.id : null };
  }

  async detail(actor: Actor, id: string) {
    uuid(id);
    const p = await this.actor(this.db, actor);
    const row = (await this.db.query<Row>('SELECT id,owner_id,body FROM cloud_support_tickets WHERE appid=$1 AND id=$2', [supportAppid(), id])).rows[0];
    if (!row || (!p.staff && row.owner_id !== p.id)) fail(404, 'RESOURCE_NOT_FOUND');
    await this.actor(this.db, actor);
    return openTraveller(row.body, aad(supportAppid(), row)) as SupportTicket;
  }

  async save(actor: Actor, id: string | undefined, input: unknown) {
    if (id) uuid(id);
    const data = id ? object(input, ['body', 'version', 'close', 'requestKey'])
      : object(input, ['subject', 'body', 'requestKey'], ['orderId']);
    const body = prose(data.body, 2000);
    const key = text(data.requestKey, 16, 64);
    if (!/^[A-Za-z0-9_-]+$/.test(key)) fail(400, 'INVALID_REQUEST');
    if (id && (!Number.isSafeInteger(data.version) || typeof data.close !== 'boolean')) fail(400, 'INVALID_REQUEST');
    const subject = id ? '' : text(data.subject, 1, 100);
    const orderId = !id && data.orderId ? uuid(data.orderId) : '';
    const appid = supportAppid();
    return this.db.transaction(async tx => {
      const p = await this.actor(tx, actor, true);
      if ((!id && p.staff) || (!p.staff && data.close === true)) fail(403, 'PERMISSION_DENIED');
      const hash = sha(JSON.stringify({ id, body, subject, orderId, version: data.version, close: data.close }));
      // Unique request row serializes retries before any ticket mutation.
      await tx.query(`INSERT INTO cloud_support_requests(appid,actor_id,request_key,payload_hash,ticket_id)
        VALUES($1,$2,$3,$4,NULL) ON DUPLICATE KEY UPDATE request_key=request_key`, [appid, p.id, key, hash]);
      const prior = (await tx.query<{ payload_hash: string; ticket_id: string | null }>(
        'SELECT payload_hash,ticket_id FROM cloud_support_requests WHERE appid=$1 AND actor_id=$2 AND request_key=$3 FOR UPDATE', [appid, p.id, key],
      )).rows[0]!;
      if (prior.payload_hash !== hash) fail(409, 'IDEMPOTENCY_MISMATCH');
      const lookup = prior.ticket_id || id;
      const row = lookup && (await tx.query<Row>(
        'SELECT id,owner_id,body FROM cloud_support_tickets WHERE appid=$1 AND id=$2 FOR UPDATE', [appid, lookup],
      )).rows[0];
      if (lookup && (!row || (!p.staff && row.owner_id !== p.id))) fail(404, 'RESOURCE_NOT_FOUND');
      if (prior.ticket_id && row) return openTraveller(row.body, aad(appid, row)) as SupportTicket;
      if (orderId) {
        const owned = (await tx.query('SELECT id FROM cloud_bus_orders WHERE appid=$1 AND id=$2 AND owner_id=$3', [appid, orderId, p.id])).rows.length;
        if (!owned) fail(404, 'RESOURCE_NOT_FOUND');
      }
      const now = new Date().toISOString();
      const ticket: SupportTicket = row ? openTraveller(row.body, aad(appid, row)) as SupportTicket : {
        id: randomUUID(), subject, orderId, state: 'OPEN', version: 0, replies: [], createdAt: now, updatedAt: now,
      };
      if (id && (ticket.version !== data.version || ticket.state === 'CLOSED')) fail(409, 'VERSION_CONFLICT');
      if (ticket.replies.length >= 200) fail(409, 'TICKET_REPLY_LIMIT');
      ticket.replies.push({ kind: p.staff ? 'STAFF' : 'USER', body, at: now });
      ticket.version++;
      ticket.updatedAt = now;
      ticket.state = data.close ? 'CLOSED' : p.staff ? 'ANSWERED' : 'OPEN';
      const owner = row ? row.owner_id : p.id;
      await tx.query(`INSERT INTO cloud_support_tickets(appid,id,owner_id,state,version,body)
        VALUES($1,$2,$3,$4,$5,$6) ON DUPLICATE KEY UPDATE state=$4,version=$5,body=$6`,
      [appid, ticket.id, owner, ticket.state, ticket.version, sealTraveller(ticket, aad(appid, { id: ticket.id, owner_id: owner }))]);
      await tx.query('UPDATE cloud_support_requests SET ticket_id=$1 WHERE appid=$2 AND actor_id=$3 AND request_key=$4', [ticket.id, appid, p.id, key]);
      return ticket;
    });
  }
}
