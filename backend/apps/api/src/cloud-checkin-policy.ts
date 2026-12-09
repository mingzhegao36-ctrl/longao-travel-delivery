import { tripRoute } from './trip-route-plan.js';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Principal, Role } from './access.js';
import type { Route, Station, Trip } from './catalog.service.js';
import type { SqlExecutor } from './database.service.js';
import { CLOUD_TICKET_PREFIX, type CloudTicketStore, digest } from './cloud-ticket-store.js';
import type { MoneyContext } from './cloud-ticket-types.js';
import { matchesPlan, requireCloudActor, requirePlanIdentities } from './cloud-checkin-identity.js';
export { isCheckinStaff, loadCloudIdentity, matchesPlan, requireCheckinManager, requireCloudActor, validIdentity, } from './cloud-checkin-identity.js';
export interface CloudCheckinPlan {
  tripId: string;
  version: number;
  driverId: string;
  merchantId: string;
  driverAccountId?: string;
  merchantAccountId?: string;
  operatorKind?: 'SELF_OPERATED';
  tripVersion: number;
  routeVersion: number;
  routeName: string;
  stops: {
    stationId: string;
    stationVersion?: number;
    name: string;
    departureAt: string;
  }[];
  reason: string;
  updatedAt: string;
  scopeNote: 'CHECKIN_ARRANGEMENT_ONLY';
}
export interface CloudCheckinGrant {
  tripId: string;
  userId: string;
  role: Role;
  version: number;
  enabled: boolean;
  planVersion: number;
  stationIds: string[];
  reason: string;
  updatedAt: string;
}
export interface CloudCheckinReceipt {
  manualDecision?: 'MATCH' | 'MISMATCH';
  ticketId: string;
  tripId: string;
  stationId: string;
  actorId: string;
  role: Role;
  checkedAt: string;
  grantVersion: number;
  planVersion: number;
  mode: 'CLOUD_MYSQL';
}
export function obj(v: unknown) {
  if (!v || typeof v !== 'object' || Array.isArray(v))
    throw new BadRequestException('请提交有效表单');
  return v as Record<string, unknown>;
}
export function str(v: unknown, label: string, max = 100) {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max || /[\u0000-\u001f\u007f]/.test(v)) {
    throw new BadRequestException(label + '无效');
  }
  return v.trim();
}
export function reqKey(v: unknown) {
  const k = str(v, '请求标识', 80);
  if (!/^[a-zA-Z0-9_-]{16,80}$/.test(k))
    throw new BadRequestException('请求标识无效');
  return k;
}
export const parseJson = <T>(raw: unknown): T => (typeof raw === 'string' ? (JSON.parse(raw) as T) : (raw as T));
export function resolveTripStops(items: {
  kind: string;
  body: Station | Route | Trip;
}[], tripId: string) {
  const trip = items.find(r => r.kind === 'trips' && r.body.id === tripId)?.body as Trip | undefined;
  if (!trip)
    throw new NotFoundException('班次不存在');
  const current = items.find(r => r.kind === 'routes' && r.body.id === trip.routeId)?.body as Route | undefined;
  const route = current && tripRoute(current, trip);
  if (!route)
    throw new ConflictException('班次所属线路不存在');
  const stations = route.stationIds.map(id => items.find(r => r.kind === 'stations' && r.body.id === id)?.body as Station | undefined);
  if (!trip.enabled || stations.some(s => !s?.enabled)) {
    throw new ConflictException('班次、线路或站点已停用');
  }
  const stops = route.stationIds.map((stationId, idx) => {
    const stopTime = trip.stopTimes?.find(t => t.stationId === stationId);
    if (!stopTime)
      throw new ConflictException('班次逐站时刻不完整');
    return {
      stationId, stationVersion: stations[idx]!.checkinVersion ?? stations[idx]!.version,
      name: stations[idx]!.name, departureAt: stopTime.departureAt,
    };
  });
  return {
    trip, route, stops
  };
}
export async function readCloudPlan(tx: SqlExecutor, appid: string, tripId: string): Promise<CloudCheckinPlan | undefined> {
  const row = (await tx.query<{
    body: unknown;
  }>('SELECT body FROM cloud_checkin_plans WHERE appid=$1 AND trip_id=$2', [appid, tripId])).rows[0];
  return row ? parseJson<CloudCheckinPlan>(row.body) : undefined;
}
export async function requireFreshCloudPlan(tx: SqlExecutor, appid: string, items: {
  kind: string;
  body: Station | Route | Trip;
}[], tripId: string, lockIdentity = false) {
  const plan = await readCloudPlan(tx, appid, tripId);
  if (!plan)
    throw new NotFoundException('班次尚无核销司机安排');
  const current = checkPlanCatalog(plan, items);
  await requirePlanIdentities(tx, appid, plan, lockIdentity);
  return current;
}
export function checkPlanCatalog(plan: CloudCheckinPlan, items: {
  kind: string;
  body: Station | Route | Trip;
}[]) {
  const tripId = plan.tripId;
  const { trip, route, stops } = resolveTripStops(items, tripId);
  if (plan.tripVersion !== (trip.checkinVersion ?? trip.version)
    || plan.routeVersion !== (route.checkinVersion ?? route.version)
    || plan.stops.length !== stops.length
    || stops.some((stop, i) => plan.stops[i]?.stationId !== stop.stationId
      || plan.stops[i]?.stationVersion !== stop.stationVersion)) {
    throw new ConflictException('班次、线路或站点目录已变更，须重新确认核销司机安排');
  }
  return {
    plan: {
      ...plan, routeName: route.name, stops
    }, trip, route
  };
}
export function checkinCatalogToken(current: ReturnType<typeof resolveTripStops>) {
  return digest({
    trip: [current.trip.id, current.trip.version],
    route: [current.route.id, current.route.version],
    stations: current.stops.map(stop => [stop.stationId, stop.stationVersion]),
  });
}
export async function readCloudGrant(tx: SqlExecutor, appid: string, tripId: string, userId: string, role: Role): Promise<CloudCheckinGrant | undefined> {
  const row = (await tx.query<{
    body: unknown;
  }>('SELECT body FROM cloud_checkin_grants WHERE appid=$1 AND trip_id=$2 AND user_id=$3 AND role=$4', [appid, tripId, userId, role])).rows[0];
  return row ? parseJson<CloudCheckinGrant>(row.body) : undefined;
}
export async function requireAuthorizedStaff(tx: SqlExecutor, appid: string, items: {
  kind: string;
  body: Station | Route | Trip;
}[], p: Principal, tripId: string, stationId?: string, lockIdentity = false) {
  const u = await requireCloudActor(tx, appid, p, lockIdentity);
  const { plan, trip } = await requireFreshCloudPlan(tx, appid, items, tripId, lockIdentity);
  const g = await readCloudGrant(tx, appid, tripId, u.id, p.role);
  if (!g?.enabled || g.planVersion !== plan.version || !matchesPlan(u, p.role, plan)
    || (stationId && !g.stationIds.includes(stationId))) {
    throw new ForbiddenException('未获当前班次或上车站核销授权，或授权已撤销/改派失效');
  }
  return {
    g, plan, u, trip
  };
}
export function parseCloudTicketCode(code: unknown) {
  const raw = str(code, '票码', 120);
  if (!new RegExp('^' + CLOUD_TICKET_PREFIX + '[a-f0-9]{64}$').test(raw)) {
    throw new BadRequestException('不是有效的云端乘车核销码');
  }
  return raw.slice(CLOUD_TICKET_PREFIX.length);
}
export async function validateCloudTicketInContext(store: CloudTicketStore, tx: SqlExecutor, appid: string, items: {
  kind: string;
  body: Station | Route | Trip;
}[], tripId: string, stationId: string, token: string) {
  const tokenHash = digest(token);
  const ticketRow = (await tx.query<{
    id: string;
    order_id: string;
    state: string;
    body: string;
  }>('SELECT id,order_id,state,body FROM cloud_bus_tickets WHERE appid=$1 AND token_hash=$2', [appid, tokenHash])).rows[0];
  if (!ticketRow)
    throw new NotFoundException('票券不存在');
  const order = await store.loadOrder(tx, appid, ticketRow.order_id);
  const ctx: MoneyContext = {
    tx, appid, order
  };
  const tickets = await store.tickets(ctx);
  const ticket = tickets.find(t => t.id === ticketRow.id);
  if (!ticket || ticket.token !== token)
    throw new NotFoundException('票券不存在');
  if (order.selection.tripId !== tripId || order.selection.from.id !== stationId) {
    throw new ConflictException('票券不属于当前班次或当前上车站');
  }
  const existing = (await tx.query<{
    ticket_id: string;
  }>('SELECT ticket_id FROM cloud_checkins WHERE appid=$1 AND ticket_id=$2', [appid, ticket.id])).rows[0];
  if (existing || ticket.state === 'CHECKED_IN' || ticketRow.state === 'CHECKED_IN') {
    throw new ConflictException('该票已核销，请核对原记录');
  }
  if (ticket.state !== 'ISSUED' || ticketRow.state !== 'ISSUED') {
    throw new ConflictException('票券存在退票申请或已退票，不可核销');
  }
  const payment = await store.payment(ctx);
  const activeSeats = order.reservation.seats - (order.refundedSeats || 0);
  if (order.status !== 'PAID' || order.paymentStatus !== 'PAID' || order.inventoryStatus !== 'SOLD'
    || payment?.state !== 'PAID' || !payment.transactionId
    || payment.amountFen !== order.amountDueFen || activeSeats <= 0) {
    throw new ConflictException('票券未满足付款或座位有效状态');
  }
  await store.reservations(ctx, 'SOLD', activeSeats);
  if (ticket.ticketType === 'CHILD_HALF') {
    const avail = tickets.filter(t => !['REFUND_PENDING', 'REFUNDED'].includes(t.state));
    if (avail.filter(t => t.ticketType === 'CHILD_HALF').length > avail.filter(t => t.eligibleCompanion).length * 2) {
      throw new ConflictException('陪同成人正在退票或人数不足，暂不可核销儿童票');
    }
  }
  const { trip } = resolveTripStops(items, tripId);
  const stop = trip.stopTimes?.find(s => s.stationId === stationId);
  if (!stop || Date.parse(stop.departureAt) !== Date.parse(order.selection.departureAt)) {
    throw new ConflictException('上车时刻已变化，请先由运营核对');
  }
  const end = Date.parse(order.selection.departureAt);
  const dayStr = new Date(end + 28800000).toISOString().slice(0, 10);
  const start = Date.parse(dayStr + 'T00:00:00+08:00');
  if (Date.now() < start || Date.now() >= end) {
    throw new ConflictException('仅在乘客上车站发车当天 00:00 至发车前允许核销');
  }
  return {
    ticket, order, ctx
  };
}
