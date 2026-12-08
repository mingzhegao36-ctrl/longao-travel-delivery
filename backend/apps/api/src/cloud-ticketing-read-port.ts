import { requireNoTripReferences } from './trip-reference-storage.js';
import { ConflictException } from '@nestjs/common';
import type { SqlExecutor } from './database.service.js';
import type { Trip } from './catalog.service.js';
import type { ImpactCheck } from './catalog-impact.js';
import { ensureMayDeactivate } from './catalog-operation-policy.js';

export const refundTerminal = "'SUCCEEDED','REJECTED','WITHDRAWN','SUPERSEDED'";
export const careTerminal = "'SUCCEEDED','REJECTED'";

export async function assertNoLiveTripOccupancy(tx: SqlExecutor, appid: string, trips: Trip[], requireStorage = false) {
  if (!trips.length) return;
  // A directory may be installed before the order tables. A disabled sales switch does not erase old orders.
  const tableExists = async (name: string) => (await tx.query(
    'SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = $1',
    [name],
  )).rows.length > 0;
  if (!requireStorage && process.env.BUS_ORDER_STORE !== 'mysql' && !await tableExists('cloud_bus_orders')) return;
  const ids = trips.map(trip => trip.id);
  const args = [appid, ...ids];
  const slots = ids.map((_, index) => '$' + (index + 2)).join(',');
  const occupied = await tx.query(
    `SELECT 1 FROM cloud_bus_reservations WHERE appid=$1 AND trip_id IN (${slots})
       AND state IN ('HELD','SOLD') AND seats > 0 LIMIT 1`, args);
  ensureMayDeactivate(occupied.rows.length > 0);
  const pending = await tx.query(
    `SELECT 1 FROM cloud_bus_orders WHERE appid=$1 AND trip_id IN (${slots})
       AND state IN ('SUBMITTED','REVIEW') LIMIT 1`, args);
  ensureMayDeactivate(pending.rows.length > 0);
  if (requireStorage || process.env.CLOUD_TICKETING_ENABLED === 'true' || await tableExists('cloud_bus_tickets')) {
    const tickets = await tx.query(
      `SELECT 1 FROM cloud_bus_orders o JOIN cloud_bus_tickets t ON t.appid=o.appid AND t.order_id=o.id
         WHERE o.appid=$1 AND o.trip_id IN (${slots}) AND t.state <> 'REFUNDED' LIMIT 1`, args);
    ensureMayDeactivate(tickets.rows.length > 0);
  }
}

export async function assertNoUnsettledOrdersForTrips(tx: SqlExecutor, appid: string, trips: Trip[]) {
  if (!trips.length) return;
  // A disabled module may still hold historical orders. Every occupancy query must succeed.
  const args = [appid, ...trips.map(t => t.id)];
  const scope = 'appid=$1 AND trip_id IN (' + trips.map((_, i) => '$' + (i + 2)).join(',') + ')';
  const pending = await tx.query('SELECT 1 FROM cloud_bus_orders WHERE ' + scope +
    " AND state IN ('SUBMITTED','REVIEW') LIMIT 1", args);
  if (pending.rows.length) throw new ConflictException('站点关联未结束订单，请先核对订单');
  const held = await tx.query('SELECT 1 FROM cloud_bus_reservations WHERE ' + scope +
    " AND state='HELD' AND seats>0 LIMIT 1", args);
  if (held.rows.length) throw new ConflictException('站点仍有活跃占座，请先处理预留');
  const orders = ' FROM cloud_bus_orders o WHERE o.' + scope.replace('trip_id', 'o.trip_id');
  for (const table of ['cloud_bus_refunds', 'cloud_bus_care']) {
    if (table === 'cloud_bus_care' && process.env.CLOUD_BUS_AFTERSALES_ENABLED !== 'true') continue;
    const terminal = table === 'cloud_bus_refunds' ? refundTerminal : careTerminal;
    const open = await tx.query('SELECT 1' + orders + ' AND EXISTS (SELECT 1 FROM ' + table +
      ' r WHERE r.appid=o.appid AND r.order_id=o.id AND r.state NOT IN (' + terminal + ')) LIMIT 1', args);
    if (open.rows.length) throw new ConflictException('站点关联未完结退票或售后');
  }
  const unresolved =
    " AND (NOT EXISTS (SELECT 1 FROM cloud_bus_tickets t WHERE t.appid=o.appid AND t.order_id=o.id)" +
      " OR EXISTS (SELECT 1 FROM cloud_bus_tickets t WHERE t.appid=o.appid AND t.order_id=o.id" +
      " AND t.state NOT IN ('CHECKED_IN','REFUNDED')))";
  const paid = await tx.query('SELECT 1' + orders + " AND o.state='PAID'" + unresolved + ' LIMIT 1', args);
  if (paid.rows.length) throw new ConflictException('站点关联尚未履约或关闭的票券');
}


export async function readTripImpactChecks(tx: SqlExecutor, appid: string, tripId: string): Promise<ImpactCheck[]> {
  const connected = process.env.BUS_ORDER_STORE === 'mysql';
  const ticketing = connected && process.env.CLOUD_TICKETING_ENABLED === 'true';
  const checkin = ticketing && process.env.CLOUD_CHECKIN_ENABLED === 'true';
  const count = async (sql: string) => Number((await tx.query<{ n: number }>(sql, [appid, tripId])).rows[0].n);
  const orders = 'SELECT id FROM cloud_bus_orders WHERE appid=$1 AND trip_id=$2';
  const unknown = '该业务尚未接入当前云存储，须另行核对';
  return [
    {
      key: 'orders', label: '历史客运订单',
      count: connected ? await count('SELECT COUNT(*) n FROM cloud_bus_orders WHERE appid=$1 AND trip_id=$2') : null,
      detail: connected ? '包含取消和到期订单，原单快照保留' : '客运订单存储未接入，影响未知',
    },
    {
      key: 'occupiedOrders', label: '仍占座的客运订单',
      count: connected ? await count("SELECT COUNT(DISTINCT order_id) n FROM cloud_bus_reservations " +
        "WHERE appid=$1 AND trip_id=$2 AND state IN ('HELD','SOLD')") : null,
      detail: connected ? '按订单去重；未释放的预留仍计入' : '库存存储未接入，影响未知',
    },
    {
      key: 'tickets', label: '已生成票券',
      count: ticketing ? await count(`SELECT COUNT(*) n FROM cloud_bus_tickets WHERE appid=$1 AND order_id IN (${orders})`) : null,
      detail: ticketing ? '包含已核销和已退票的历史票券记录' : unknown,
    },
    {
      key: 'checkins', label: '核销记录',
      count: checkin ? await count('SELECT COUNT(*) n FROM cloud_checkins WHERE appid=$1 AND trip_id=$2') : null,
      detail: checkin ? '已核销回执保留，不自动释放库存' : unknown,
    },
    {
      key: 'releases', label: '退款放座记录',
      count: ticketing ? await count("SELECT COUNT(*) n FROM cloud_bus_tickets WHERE appid=$1 " +
        `AND state='REFUNDED' AND order_id IN (${orders})`) : null,
      detail: ticketing ? '已原路退款并释放座位的票券数量' : unknown,
    },
    {
      key: 'refunds', label: '退票申请记录',
      count: ticketing ? await count(`SELECT COUNT(*) n FROM cloud_bus_refunds WHERE appid=$1 AND order_id IN (${orders})`) : null,
      detail: ticketing ? '包含处理中、已退和已关闭申请' : unknown,
    },
    { key: 'corrections', label: '票券纠错记录', count: null, detail: unknown },
    { key: 'dispatch', label: '调度安排', count: null, detail: unknown },
    { key: 'freight', label: '未结束跟班货运订单', count: null, detail: unknown },
  ];
}

export async function hasTripOrders(tx: SqlExecutor, appid: string, tripId: string) {
  const result = await tx.query('SELECT 1 FROM cloud_bus_orders WHERE appid=$1 AND trip_id=$2 LIMIT 1', [appid, tripId]);
  return result.rows.length > 0;
}

export async function bookedTripIds(tx: SqlExecutor, appid: string): Promise<Set<string>> {
  if (process.env.BUS_ORDER_STORE !== 'mysql') return new Set();
  const result = await tx.query<{ trip_id: string }>('SELECT DISTINCT trip_id FROM cloud_bus_orders WHERE appid=$1', [appid]);
  return new Set(result.rows.map(row => row.trip_id));
}

export function assertTripHasNoTicketingHistory(tx: SqlExecutor, appid: string, tripId: string) {
  const hasStore = process.env.BUS_ORDER_STORE === 'mysql';
  return requireNoTripReferences(tx, appid, tripId, [
    { table: 'cloud_bus_orders', required: hasStore, reason: '该班次有历史订单（含取消和退款订单），不能永久删除' },
    { table: 'cloud_bus_reservations', required: hasStore, reason: '该班次有锁座或售票库存记录，不能永久删除' },
    { table: 'cloud_bus_incidents', required: process.env.CLOUD_BUS_AFTERSALES_ENABLED === 'true',
      reason: '该班次已有运营异常或售后记录，不能永久删除' },
  ]);
}
