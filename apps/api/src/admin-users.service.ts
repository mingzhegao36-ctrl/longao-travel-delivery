import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from './access.js';
import { accountProfile } from './account-profile.js';
import { requireBusiness } from './admin-business-policy.js';
import { config, object, uuid, type AdminRequest } from './admin-http.js';
import { audit, session } from './admin-session.js';
import {
  accountFilterConditions, cleanText, editProfile, filters, matches, safeLabel, totals, travellerView, userView,
} from './admin-users-view.js';
import { findOrderOwnerId, readOrdersByOwners, readRefundsByOwner } from './cloud-ticketing-summary-port.js';
import { readStaffLinkedOwners } from './cloud-identity-read-port.js';
import { readTravellersByOwners } from './cloud-traveller-read-port.js';
import { readSupportTicketsByOwner } from './cloud-support-read-port.js';
import { CloudTicketStore } from './cloud-ticket-store.js';
import type { CloudRefund } from './cloud-ticket-types.js';
import { DatabaseService, type SqlExecutor } from './database.service.js';
import { latestIdentity, publicIdentity } from './identity-verification-store.js';
import { parseWechatIdentity, sameStaffActor } from './staff-identity.js';
import { staffLink } from './staff-store.js';
import type { Traveller } from './travellers.service.js';

type Account = { id: string; identity: unknown; updated_at: Date };
const eligible = `appid=$1 AND JSON_CONTAINS(identity, '"USER"', '$.roles')`;
const columns = 'SELECT id,identity,updated_at FROM auth_users WHERE ' + eligible;
const recent = (a: { createdAt: string }, b: { createdAt: string }) => Date.parse(b.createdAt) - Date.parse(a.createdAt);

export function requireUserAccess(p: Principal) {
  requireBusiness(p, ['admin.orders.read']);
  requireBusiness(p, ['admin.support']);
}

async function account(tx: SqlExecutor, appid: string, id: string, lock = false) {
  const row = (await tx.query<Account>(columns + ' AND id=$2' + (lock ? ' FOR UPDATE' : ''), [appid, id])).rows[0];
  if (!row) throw new NotFoundException();
  return { user: parseWechatIdentity(row), updated: row.updated_at };
}

@Injectable()
export class AdminUsersService {
  constructor(private readonly db: DatabaseService, private readonly store: CloudTicketStore) {}

  async list(req: AdminRequest, query: unknown) {
    requireUserAccess((await session(this.db, req)).principal);
    const result = await this.listPage(query);
    requireUserAccess((await session(this.db, req)).principal);
    return result;
  }

  private async listPage(query: unknown) {
    const { appid, environment } = config();
    const f = filters(query);
    const scan = !!f.q && !f.id && !f.orderId;
    const found: { row: Account; people: Traveller[]; unreadable: number }[] = [];
    let cursor = f.cursor;
    let truncated = false;
    const where = ['id>$2', ...accountFilterConditions(f)];
    const args = [appid, cursor];
    if (f.id || f.orderId) {
      const ownerId = f.id || await findOrderOwnerId(this.db, appid, f.orderId);
      if (ownerId === null) return { items: [], nextCursor: null, truncated: false };
      args.push(ownerId);
      where.push('id=$3');
    }
    const predicate = ' AND ' + where.join(' AND ') + ' ORDER BY id';
    for (let batch = 0; batch < 10; batch++) {
      args[1] = cursor;
      const { rows } = await this.db.query<Account>(columns + predicate + (scan ? ' LIMIT 200' : ' LIMIT 31'), args);
      if (!rows.length) break;
      const passengers = await readTravellersByOwners(this.db, appid, rows.map(r => r.id));
      for (const row of rows) {
        cursor = row.id;
        const people = passengers.get(row.id)?.people ?? [];
        if (!scan || matches(f.q, appid, parseWechatIdentity(row), people)) {
          found.push({ row, people, unreadable: passengers.get(row.id)?.unreadable ?? 0 });
        }
        if (found.length > 30) break;
      }
      if (!scan || found.length > 30 || rows.length < 200) break;
      if (batch === 9) {
        const more = await this.db.query('SELECT id FROM auth_users WHERE ' + eligible + predicate + ' LIMIT 1', [appid, cursor]);
        truncated = more.rows.length > 0;
      }
    }
    const page = found.slice(0, 30);
    const nextCursor = found.length > 30 ? page[29].row.id : truncated ? cursor : null;
    if (!page.length) return { items: [], nextCursor, truncated };
    const ids = page.map(item => item.row.id);
    const orders = await readOrdersByOwners(this.db, this.store, appid, ids);
    const linked = await readStaffLinkedOwners(this.db, environment, appid, ids);
    const items = page.map(({ row, people, unreadable }) => ({
      ...userView(appid, parseWechatIdentity(row), people, linked.has(row.id), row.updated_at),
      travellerCount: people.length + unreadable, ...totals(orders.get(row.id) ?? []),
    }));
    return { items, nextCursor, truncated };
  }

  async detail(req: AdminRequest, raw: string) {
    const { principal } = await session(this.db, req);
    requireUserAccess(principal);
    const result = await this.db.transaction(tx => this.view(tx, config().appid, uuid(raw).toLowerCase(), principal), true);
    requireUserAccess((await session(this.db, req)).principal);
    return result;
  }

  private async view(tx: SqlExecutor, appid: string, id: string, p: Principal) {
    const { user, updated } = await account(tx, appid, id);
    const linked = !!await staffLink(tx, appid, id);
    const canToggleStatus = !linked && !user.roles.includes('ADMIN') && !await sameStaffActor(tx, appid, id, p.staff!.canonicalActorId);
    const group = (await readTravellersByOwners(tx, appid, [id])).get(id);
    const people = group?.people ?? [];
    const travellers = await Promise.all(people.map(async person => {
      const state = process.env.IDENTITY_VERIFICATION_ENABLED === 'true' && person.documentType === 'CN_ID'
        ? publicIdentity(await latestIdentity(tx, appid, id, person)).state : undefined;
      return travellerView(person, !!group?.locked, state);
    }));
    const orders = (await readOrdersByOwners(tx, this.store, appid, [id])).get(id) ?? [];
    const numbers = new Map(orders.map(o => [o.id, o.orderNo]));
    const refs = await readRefundsByOwner(tx, appid, id);
    const refunds = refs.map(row => {
      const r = this.store.open<CloudRefund>('refund', appid, row.id, row.body);
      return {
        id: row.id, orderId: r.orderId, orderNo: numbers.get(r.orderId) ?? '', state: r.state,
        amountFen: r.amountFen, feeFen: r.feeFen, kind: r.kind ?? null, createdAt: r.createdAt,
      };
    }).sort(recent);
    const tickets = await readSupportTicketsByOwner(tx, appid, id);
    const supportTickets = tickets.map(ticket => ({ ...ticket, subject: safeLabel(ticket.subject, people) }))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return {
      user: {
        ...userView(appid, user, people, linked, updated),
        profileVersion: accountProfile(user.userProfile).version, canToggleStatus,
      },
      stats: {
        ...totals(orders), refundCount: refunds.length, supportTicketCount: supportTickets.length,
        travellerCount: people.length + (group?.unreadable ?? 0), unreadableTravellerCount: group?.unreadable ?? 0,
      },
      travellers, orders: orders.slice(0, 50), refunds: refunds.slice(0, 30), supportTickets: supportTickets.slice(0, 20),
    };
  }

  write(req: AdminRequest, raw: string, op: 'profile' | 'status', input: unknown) {
    return this.db.transaction(async tx => {
      const { principal: p } = await session(tx, req, true, true, true);
      requireUserAccess(p);
      const { appid } = config();
      const id = uuid(raw).toLowerCase();
      const required = op === 'profile' ? ['version'] : ['enabled'];
      const body = object(input, ['reason', ...required], op === 'profile' ? ['nickname', 'phoneAction', 'phone'] : []);
      const explanation = cleanText(body.reason);
      const { user } = await account(tx, appid, id, true);
      const people = (await readTravellersByOwners(tx, appid, [id], true)).get(id)?.people ?? [];
      const reason = safeLabel(explanation, people);
      if (op === 'profile') {
        user.userProfile = editProfile(appid, user, body);
        const version = user.userProfile.version;
        await audit(tx, p, 'users.profile.update', id, reason, version - 1, version);
      } else {
        if (typeof body.enabled !== 'boolean') throw new BadRequestException('账号状态无效');
        if (!body.enabled && (user.roles.includes('ADMIN') || await staffLink(tx, appid, id, true)
          || await sameStaffActor(tx, appid, id, p.staff!.canonicalActorId))) {
          throw new ConflictException('不能停用管理员、本人或内部员工关联账号');
        }
        user.enabled = body.enabled;
        if (!user.enabled) await tx.query('DELETE FROM auth_sessions WHERE user_id=$1', [id]);
        await audit(tx, p, user.enabled ? 'users.status.enable' : 'users.status.disable', id, reason);
      }
      await tx.query(
        'UPDATE auth_users SET identity=$3,updated_at=UTC_TIMESTAMP(3) WHERE appid=$1 AND id=$2',
        [appid, id, JSON.stringify(user)],
      );
      return this.view(tx, appid, id, p);
    });
  }
}
