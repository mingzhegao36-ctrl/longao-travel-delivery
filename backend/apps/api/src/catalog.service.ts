import { captureRoute, directoryPlan, saveRouteDraft, routeFields, tripRoute, type RoutePlan } from './trip-route-plan.js';
import { routeDirectory, guardRouteEdit, planRouteDelete } from './route-delete-policy.js';
import { guardLocalOrders } from './station-delete-storage.js';
import { deleteCommand, guardStationEdit, planStationDelete, rejectArchived, stationDirectory } from './station-delete-policy.js';
import { stationCoordinates } from './station-coordinates.js';
import { cutoffBeforeDeparture, presaleEnd } from './ticket-sale-settings.js';
import { assertTripSlot, ensureMayDeactivate, liveTripsFor, setCatalogState } from './catalog-operation-policy.js';
import { previewSchedule, scheduleInput, vehiclePlate } from './catalog-schedule.js';
import { localSchedulePublish, localScheduleResult } from './catalog-schedule-store.js';
import { requireRunningTrip, tripSuspended } from './trip-suspension.js';
import {localWorkflowSchema} from './trip-change-workflow.js';
import { localTripImpact } from './catalog-impact.js';
import {adjustmentContext,localAdjustmentSchema,previewAdjustment,saveInput,checkReplay,newPlan,type ChangePlan} from './catalog-adjustment.js';
import { sale, validateSchedule, validateFares, type StopTime, type IntervalFare } from './sale-policy.js';
import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException, type OnModuleDestroy } from '@nestjs/common';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoEnabled } from './auth.service.js';
import { segmentInventory, reserveSegments } from './bus-inventory.js';

type Kind = 'stations' | 'routes' | 'trips';
interface Base {
  id: string;
  version: number;
  checkinVersion?: number;
  salesPaused?: boolean;
  hiddenFromPublic?: boolean;
  publicBookingEnabled?: boolean;
  enabled: boolean;
  updatedAt: string;
}
export interface Station extends Base {
  deleted?: boolean;
  city?: string; name: string; address: string; guidance: string; latitude?: number; longitude?: number;
}
export interface Route extends Base { draft?: RoutePlan & { travelMinutes?: number[] }; legacyPlan?: RoutePlan; travelMinutes?: number[]; deleted?: boolean; name: string; stationIds: string[]; intervalFares?: IntervalFare[] }
export interface TripSuspension {
  confirmedAt: string;
  reason: string;
  requestKey: string;
  actorId: string;
  previewToken: string;
}
export interface Trip extends Base { cancelledAt?: string; routePlan?: RoutePlan; archivedAt?: string; suspension?: TripSuspension; vehiclePlate?: string; routeId: string; departureAt: string; cutoffAt: string; fareFen: number; capacity: number; stopTimes?: StopTime[] }
type Item = Station | Route | Trip;
const kinds: Kind[] = ['stations', 'routes', 'trips'];
const day = 86400000;
export function chinaDate(time = Date.now()) { return new Date(time + 8 * 3600000).toISOString().slice(0, 10); }
function fail(message: string): never { throw new BadRequestException(message); }
function str(value: unknown, label: string, max: number, required = true) {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) fail(`${label}须填写，且不超过 ${max} 字`);
  return value.trim();
}
function integer(value: unknown, label: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) fail(`${label}须为 ${min} 至 ${max} 的整数`);
  return value;
}
function timestamp(value: unknown, label: string) {
  const s = str(value, label, 25);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+08:00$/.test(s) || !Number.isFinite(Date.parse(s)) || new Date(Date.parse(s) + 8 * 3600000).toISOString().slice(0, 19) !== s.slice(0, 19)) fail(`${label}须为有效北京时间，精确到分钟`);
  return s;
}

// Local development adapter only. Production must supply a separately verified store.
@Injectable()
export class CatalogService implements OnModuleDestroy {
  private connection?: DatabaseSync;
  private db() {
    if (!demoEnabled()) throw new ServiceUnavailableException('线路服务目前仅在本地开发环境开放');
    if (!this.connection) {
      const path = process.env.CATALOG_DB_PATH || fileURLToPath(new URL('../../../.local/catalog.sqlite', import.meta.url));
      mkdirSync(dirname(path), { recursive: true });
      const db = new DatabaseSync(path, { timeout: 3000 });
      db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS trip_suspensions (trip_id TEXT PRIMARY KEY,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS suspension_orders (order_id TEXT PRIMARY KEY,trip_id TEXT NOT NULL,owner_id TEXT NOT NULL,body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS suspension_orders_trip ON suspension_orders(trip_id);
        CREATE TABLE IF NOT EXISTS suspension_exclusions (ticket_id TEXT PRIMARY KEY,trip_id TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS suspension_events (seq INTEGER PRIMARY KEY,trip_id TEXT NOT NULL,actor_id TEXT NOT NULL,action TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS suspension_contacts (id TEXT PRIMARY KEY,trip_id TEXT NOT NULL,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS trip_incidents (id TEXT PRIMARY KEY,actor_id TEXT NOT NULL,request_key TEXT NOT NULL,payload_hash TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(actor_id,request_key));
        CREATE TABLE IF NOT EXISTS bus_refunds (id TEXT PRIMARY KEY,order_id TEXT NOT NULL,owner_id TEXT NOT NULL,request_key TEXT NOT NULL,payload_hash TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(owner_id,request_key));
        CREATE INDEX IF NOT EXISTS bus_refunds_order ON bus_refunds(order_id);
        CREATE TABLE IF NOT EXISTS refund_events (seq INTEGER PRIMARY KEY,refund_id TEXT NOT NULL,actor_id TEXT NOT NULL,action TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS refund_ticket_claims (ticket_id TEXT PRIMARY KEY,refund_id TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS refund_withdrawals (owner_id TEXT NOT NULL,request_key TEXT NOT NULL,refund_id TEXT NOT NULL,payload_hash TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(owner_id,request_key));
        CREATE TABLE IF NOT EXISTS ticket_corrections (id TEXT PRIMARY KEY,order_id TEXT NOT NULL,ticket_id TEXT NOT NULL,owner_id TEXT NOT NULL,request_key TEXT NOT NULL,payload_hash TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(owner_id,request_key));
        CREATE TABLE IF NOT EXISTS correction_events (seq INTEGER PRIMARY KEY AUTOINCREMENT,correction_id TEXT NOT NULL,actor_id TEXT NOT NULL,action TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS ticket_funding (ticket_id TEXT NOT NULL,payment_id TEXT NOT NULL,amount_fen INTEGER NOT NULL,PRIMARY KEY(ticket_id,payment_id));
        CREATE TABLE IF NOT EXISTS ticket_money_refunds (id TEXT PRIMARY KEY,parent_id TEXT NOT NULL,ticket_id TEXT NOT NULL,payment_id TEXT NOT NULL,amount_fen INTEGER NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS ticket_money_refunds_parent ON ticket_money_refunds(parent_id);
        CREATE TABLE IF NOT EXISTS local_refund_gateway (id TEXT PRIMARY KEY,payment_id TEXT NOT NULL,amount_fen INTEGER NOT NULL,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS refund_receipts (refund_id TEXT PRIMARY KEY,transaction_id TEXT NOT NULL UNIQUE,payment_id TEXT NOT NULL,amount_fen INTEGER NOT NULL,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS bus_ticket_releases (ticket_id TEXT PRIMARY KEY,order_id TEXT NOT NULL,refund_id TEXT NOT NULL,created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS checkin_grants (trip_id TEXT NOT NULL,user_id TEXT NOT NULL,role TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(trip_id,user_id,role));
        CREATE TABLE IF NOT EXISTS checkin_grant_events (seq INTEGER PRIMARY KEY,trip_id TEXT NOT NULL,actor_id TEXT NOT NULL,before_json TEXT,after_json TEXT NOT NULL,created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS bus_checkins (ticket_id TEXT PRIMARY KEY,trip_id TEXT NOT NULL,body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS bus_checkins_trip ON bus_checkins(trip_id);
        CREATE TABLE IF NOT EXISTS checkin_requests (actor_id TEXT NOT NULL,request_key TEXT NOT NULL,role TEXT NOT NULL,trip_id TEXT NOT NULL,payload_hash TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(actor_id,request_key));
        CREATE TABLE IF NOT EXISTS ticket_restrictions (ticket_id TEXT PRIMARY KEY,kind TEXT NOT NULL,actor_id TEXT NOT NULL,updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS bus_tickets (id TEXT PRIMARY KEY, order_id TEXT NOT NULL, passenger_id TEXT NOT NULL, token TEXT NOT NULL UNIQUE, body TEXT NOT NULL, UNIQUE(order_id,passenger_id));
        CREATE TABLE IF NOT EXISTS dispatch_resources (kind TEXT NOT NULL, id TEXT NOT NULL, merchant_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(kind,id));
        CREATE UNIQUE INDEX IF NOT EXISTS dispatch_vehicle_plate ON dispatch_resources(json_extract(body,'$.plate')) WHERE kind='vehicles';
        CREATE TABLE IF NOT EXISTS dispatch_configs (trip_id TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS dispatch_plans (trip_id TEXT PRIMARY KEY, merchant_id TEXT NOT NULL, vehicle_id TEXT NOT NULL, driver_id TEXT NOT NULL, start_at TEXT NOT NULL, end_at TEXT NOT NULL, body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS dispatch_vehicle_time ON dispatch_plans(vehicle_id,start_at,end_at);
        CREATE INDEX IF NOT EXISTS dispatch_driver_time ON dispatch_plans(driver_id,start_at,end_at);
        CREATE TABLE IF NOT EXISTS dispatch_events (seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, item_id TEXT NOT NULL, actor_id TEXT NOT NULL, before_json TEXT, after_json TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS dispatch_requests (actor_id TEXT NOT NULL, request_key TEXT NOT NULL, payload_hash TEXT NOT NULL, trip_id TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY(actor_id,request_key));
        CREATE TABLE IF NOT EXISTS dispatch_reports (id TEXT PRIMARY KEY, trip_id TEXT NOT NULL, driver_id TEXT NOT NULL, merchant_id TEXT NOT NULL, actor_id TEXT NOT NULL, request_key TEXT NOT NULL, payload_hash TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(actor_id,request_key));
        CREATE TABLE IF NOT EXISTS bus_reservations (order_id TEXT NOT NULL, trip_id TEXT NOT NULL, from_id TEXT NOT NULL, to_id TEXT NOT NULL, seats INTEGER NOT NULL CHECK(seats > 0), state TEXT NOT NULL CHECK(state IN ('HELD','SOLD','RELEASED')), payment_deadline TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(order_id,from_id,to_id));
        CREATE INDEX IF NOT EXISTS bus_reservations_trip ON bus_reservations(trip_id,state);
        CREATE TABLE IF NOT EXISTS payment_attempts (order_id TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, body TEXT NOT NULL, next_check_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS local_payment_gateway (id TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS payment_receipts (payment_id TEXT PRIMARY KEY, transaction_id TEXT NOT NULL UNIQUE, order_id TEXT NOT NULL, amount_fen INTEGER NOT NULL, currency TEXT NOT NULL, paid_at TEXT NOT NULL, mode TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS payment_callbacks (event_id TEXT PRIMARY KEY, payment_id TEXT NOT NULL, payload_hash TEXT NOT NULL, received_at TEXT NOT NULL, processed INTEGER NOT NULL DEFAULT 0, next_check_at INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS payment_anomalies (payment_id TEXT NOT NULL, code TEXT NOT NULL, observed_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(payment_id,code));
        CREATE TABLE IF NOT EXISTS catalog_items (kind TEXT NOT NULL, id TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS catalog_kind ON catalog_items(kind);
        CREATE TABLE IF NOT EXISTS catalog_audit (seq INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, kind TEXT NOT NULL, item_id TEXT NOT NULL, before_json TEXT, after_json TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS catalog_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS bus_orders (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, request_key TEXT NOT NULL, payload_hash TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(owner_id, request_key));
        CREATE INDEX IF NOT EXISTS bus_orders_owner ON bus_orders(owner_id, created_at);
        CREATE TABLE IF NOT EXISTS bus_order_events (seq INTEGER PRIMARY KEY, order_id TEXT NOT NULL, actor_id TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS travellers (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, is_self INTEGER NOT NULL, body TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS travellers_owner ON travellers(owner_id);
        CREATE UNIQUE INDEX IF NOT EXISTS travellers_self ON travellers(owner_id) WHERE is_self = 1;
        CREATE TABLE IF NOT EXISTS traveller_events (seq INTEGER PRIMARY KEY, traveller_id TEXT NOT NULL, actor_id TEXT NOT NULL, action TEXT NOT NULL, version INTEGER NOT NULL, created_at TEXT NOT NULL);`);
      db.exec(localAdjustmentSchema);
      db.exec(localWorkflowSchema);
      this.connection = db;
      this.seed();
    }
    return this.connection;
  }
  onModuleDestroy() { this.connection?.close(); this.connection = undefined; }
  transaction<T>(operation: (db: DatabaseSync) => T): T {
    const db = this.db();
    // Composite ticket workflows reuse the same connection and atomic boundary.
    // A savepoint also rolls back a nested operation if its caller handles an error.
    if(db.isTransaction){
      const name='nested_'+Math.random().toString(36).slice(2);
      db.exec('SAVEPOINT '+name);
      try{const result=operation(db);db.exec('RELEASE '+name);return result;}
      catch(error){db.exec('ROLLBACK TO '+name);db.exec('RELEASE '+name);throw error;}
    }
    db.exec('BEGIN IMMEDIATE');
    try { const result = operation(db); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  orderSelection(tripId: string, fromId: string, toId: string) {
    const trip = this.get<Trip>('trips', tripId);
    requireRunningTrip(this.db(),tripId);
    if (!trip.enabled || trip.archivedAt || trip.suspension) throw new ConflictException('班次已停用或截止，请返回重新选择');
    const route = tripRoute(this.get<Route>('routes', trip.routeId), trip);
    const stations = route.stationIds.map(id => this.get<Station>('stations', id));
    if (!route.enabled || stations.some(s => !s.enabled)) throw new ConflictException('线路或站点已停用，请返回重新选择');
    if (trip.salesPaused || route.salesPaused || route.hiddenFromPublic || stations.some(station => station.salesPaused)) {
      throw new ConflictException('该班次、线路或站点已暂停新售');
    }
    const fromIndex = stations.findIndex(s => s.id === fromId), toIndex = stations.findIndex(s => s.id === toId);
    if (fromIndex < 0 || toIndex <= fromIndex) fail('上下车站不属于有效的正向区间');
    const offer = sale(route.stationIds, trip.stopTimes, route.intervalFares, fromId, toId);
    if (!offer) throw new ConflictException('区间未配置、超出预售窗口或上车站已停售');
    const snapshot = { tripId: trip.id, vehiclePlate: trip.vehiclePlate || '', routeId: route.id, routeName: route.name, departureAt: offer.departureAt, arrivalAt: offer.arrivalAt, originDepartureAt: trip.departureAt, cutoffAt: offer.cutoffAt, referenceFareFen: offer.fareFen, from: stations[fromIndex], to: stations[toIndex] };
    const selectionVersion = createHash('sha256').update(JSON.stringify({ snapshot, tripVersion: trip.version, routeVersion: route.version, stations: stations.map(s => [s.id, s.version]) })).digest('hex');
    const segments = segmentInventory(this.db(), tripId, route.stationIds, trip.capacity).slice(fromIndex, toIndex);
    return { ...snapshot, selectionVersion, remaining: Math.min(...segments.map(s => s.remaining)), dataMode: 'local-persisted-demo' as const, paymentEnabled: false };
  }
  reserveOrder(orderId: string, tripId: string, fromId: string, toId: string, seats: number, deadline: string, createdAt: string) {
    if (!this.db().isTransaction) throw new Error('库存预留必须位于订单事务内');
    const trip = this.get<Trip>('trips', tripId), route = tripRoute(this.get<Route>('routes', trip.routeId), trip);
    const start = route.stationIds.indexOf(fromId), end = route.stationIds.indexOf(toId);
    if (start < 0 || end <= start) fail('无效预留区间');
    return reserveSegments(this.db(), orderId, tripId, segmentInventory(this.db(), tripId, route.stationIds, trip.capacity).slice(start, end), seats, deadline, createdAt);
  }
  private all<T extends Item>(kind: Kind): T[] {
    return this.db().prepare('SELECT body FROM catalog_items WHERE kind = ? ORDER BY rowid').all(kind).map(row => JSON.parse(String(row.body)) as T);
  }
  private get<T extends Item>(kind: Kind, id: string): T {
    const row = this.db().prepare('SELECT body FROM catalog_items WHERE kind = ? AND id = ?').get(kind, id);
    if (!row) throw new NotFoundException('记录不存在或已不可查询，请刷新');
    return JSON.parse(String(row.body)) as T;
  }
  private write(kind: Kind, item: Item, actor: string, before: Item | null) {
    const db = this.db();
    db.prepare('INSERT INTO catalog_items(kind,id,body) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(kind, item.id, JSON.stringify(item));
    db.prepare('INSERT INTO catalog_audit(actor_id,kind,item_id,before_json,after_json,created_at) VALUES(?,?,?,?,?,?)').run(actor, kind, item.id, before ? JSON.stringify(before) : null, JSON.stringify(item), item.updatedAt);
  }
  private seed() {
    const db = this.connection!;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!db.prepare('SELECT value FROM catalog_meta WHERE key = ?').get('initialized')) {
        if (process.env.CATALOG_SEED === 'true') {
          const base = { version: 1, enabled: true, updatedAt: new Date().toISOString() };
          const stations: Station[] = ['哈尔滨示例站', '亚布力示例站', '雪乡示例站'].map((name, i) => ({
            ...base,
            id: `sample-station-${i + 1}`,
            name,
            latitude: [45.768, 44.933, 44.471][i],
            longitude: [126.621, 128.602, 128.918][i],
            address: '演示地址，请勿据此乘车',
            guidance: '此为虚构集合点，正式站点及指引待运营录入。',
          }));
          stations.forEach(s => this.write('stations', s, 'seed', null));
          const routes: Route[] = [
            { ...base, id: 'sample-route-1', name: '哈尔滨至雪乡 · 演示', stationIds: stations.map(s => s.id) },
            { ...base, id: 'sample-route-2', name: '雪乡至哈尔滨 · 演示', stationIds: stations.map(s => s.id).reverse() },
          ];
          routes.forEach(r => { r.intervalFares = r.stationIds.flatMap((fromId,i)=>r.stationIds.slice(i+1).map(toId=>({fromId,toId,fareFen:9800}))); this.write('routes', r, 'seed', null); });
          for (let offset = 1; offset <= 7; offset++) for (const [index, route] of routes.entries()) {
            const date = chinaDate(Date.now() + offset * day);
            this.write('trips', { ...base, id: `sample-trip-${offset}-${index}`, routeId: route.id, departureAt: `${date}T${index ? '14' : '08'}:00:00+08:00`, cutoffAt: `${date}T${index ? '13' : '07'}:30:00+08:00`, fareFen: 9800, capacity: 30, stopTimes: route.stationIds.map((stationId,i)=>({stationId, arrivalAt: `${date}T${String((index ? 14 : 8)+i).padStart(2,'0')}:00:00+08:00`, departureAt: `${date}T${String((index ? 14 : 8)+i).padStart(2,'0')}:00:00+08:00`})) }, 'seed', null);
          }
        }
        db.prepare('INSERT INTO catalog_meta(key,value) VALUES(?,?)').run('initialized', '1');
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  deleteStation(id: string, input: unknown, actor: string, key: string) {
    return this.archive('stations', id, input, actor, key);
  }
  deleteRoute(id: string, input: unknown, actor: string, key: string) {
    return this.archive('routes', id, input, actor, key);
  }
  private archive(kind: 'stations' | 'routes', id: string, input: unknown, actor: string, key: string) {
    const action = 'catalog.' + kind + '.delete';
    const { reason, version } = deleteCommand(input);
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) fail('无效操作标识');
    const scope = createHash('sha256').update(JSON.stringify([actor, id, key])).digest('hex');
    return this.transaction(db => {
      const prior = db.prepare("SELECT after_json FROM catalog_audit WHERE actor_id=? AND kind=? AND item_id=?")
        .get(actor, action, scope);
      if (prior) {
        const receipt = JSON.parse(String(prior.after_json)) as { version: number; reason: string; result: Station | Route };
        if (receipt.reason !== reason || receipt.version !== version) throw new ConflictException('操作标识已用于其他删除请求');
        return receipt.result;
      }
      const routes = this.all<Route>('routes');
      const trips = this.all<Trip>('trips');
      const station = kind === 'stations' ? this.get<Station>('stations', id) : undefined;
      const route = routes.find(item => item.id === id);
      let item: Route | Station;
      if (kind === 'routes') {
        item = planRouteDelete(route, version, trips);
      } else {
        const plan = planStationDelete(station, version, routes, trips);
        guardLocalOrders(db, plan.affected, plan.live);
        item = plan.item;
      }
      this.write(kind, item, actor, station ?? route ?? null);
      const receipt = { target: id, version, reason, responseCode: 200, result: item };
      db.prepare('INSERT INTO catalog_audit(actor_id,kind,item_id,before_json,after_json,created_at) ' +
        "VALUES(?,?,?,NULL,?,?)").run(actor, action, scope, JSON.stringify(receipt), item.updatedAt);
      return item;
    });
  }

  overview() {
    const { stations, archivedStationNames } = stationDirectory(this.all<Station>('stations'));
    const directory = routeDirectory(this.all<Route>('routes'));
    const routes = directory.routes.map(r => ({ ...r, available: r.enabled && r.stationIds.every(id => stations.some(s => s.id === id && s.enabled)) }));
    const trips = this.all<Trip>('trips').map(t => {
      const current = routes.find(r => r.id === t.routeId);
      // Historical trips without a route or capacity have no displayable inventory.
      const segments = current && Number.isSafeInteger(t.capacity) && t.capacity > 0
        ? segmentInventory(this.db(), t.id, tripRoute(current, t).stationIds, t.capacity)
        : [];
      return { ...t, segments };
    });
    return { stations, archivedStationNames, archivedRouteNames: directory.archivedRouteNames,
      routes, trips, dataMode: 'local-persisted-demo' };
  }
  impact(id:string,version:unknown) {
    return this.transaction(db=>{
      const trip=this.get<Trip>('trips',id),route=this.get<Route>('routes',trip.routeId);
      return localTripImpact(db,trip,route,this.all<Station>('stations'),version);
    });
  }
  adjustment(id:string,action:'context'|'get'|'preview'|'save',input:any={},actor='') {
    return this.transaction(db=>{
      const trip=this.get<Trip>('trips',id),routes=this.all<Route>('routes'),stations=this.all<Station>('stations');
      const context=adjustmentContext(trip,routes,stations);
      const read=(planId:string)=>{const row=db.prepare('SELECT body FROM trip_change_plans WHERE trip_id=? AND id=?').get(id,planId);if(!row)throw new NotFoundException('草稿不存在');return JSON.parse(String(row.body)) as ChangePlan;};
      if(action==='get'){const plan=read(String(input.planId));return {plan,stale:plan.preview.sourceRevision!==context.sourceRevision};}
      if(action==='context')return {...context,plans:db.prepare('SELECT body FROM trip_change_plans WHERE trip_id=? ORDER BY created_ms DESC,id DESC LIMIT 20').all(id).map(row=>{const p=JSON.parse(String(row.body)) as ChangePlan;return {id:p.id,reason:p.preview.proposal.reason,createdAt:p.createdAt,stale:p.preview.sourceRevision!==context.sourceRevision};})};
      const saved=action==='save'?saveInput(input):null;
      if(saved){const row=db.prepare('SELECT input_hash,body FROM trip_change_plans WHERE actor_id=? AND request_key=?').get(actor,saved.key) as {input_hash:string;body:string}|undefined;const replay=checkReplay(row,saved.inputHash);if(replay){if(replay.tripId!==id)throw new ConflictException('保存请求属于另一班次');return {plan:replay,replayed:true};}if(saved.data.parentId)read(String(saved.data.parentId));}
      const preview=previewAdjustment(trip,routes,stations,localTripImpact(db,trip,routes.find(r=>r.id===trip.routeId)!,stations,String(trip.version)),input);
      if(!saved)return preview;
      const plan=newPlan(id,actor,preview,saved.data);
      db.prepare('INSERT INTO trip_change_plans VALUES(?,?,?,?,?,?,?)').run(plan.id,id,actor,saved.key,saved.inputHash,Date.parse(plan.createdAt),JSON.stringify(plan));
      return {plan,replayed:false};
    });
  }
  save(kindValue: string, id: string | undefined, input: unknown, actor: string) {
    if (!kinds.includes(kindValue as Kind)) throw new NotFoundException('管理类型不存在');
    const kind = kindValue as Kind;
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('请提交有效表单');
    const data = input as Record<string, unknown>;
    if (typeof data.enabled !== 'boolean') fail('请选择启用状态');
    const db = this.db();
    db.exec('BEGIN IMMEDIATE');
    try {
      const before = id ? this.get<Item>(kind, id) : null;
      if (kind === 'routes') guardRouteEdit(data, before as Route | null);
      if (kind === 'stations') guardStationEdit(data, before as Station | null);
      if (before && data.version !== before.version) throw new ConflictException('数据已被更新，请取消编辑并刷新后重试');
      const base: Base = { id: id || randomUUID(), version: (before?.version || 0) + 1, enabled: data.enabled as boolean, updatedAt: new Date().toISOString() };
      let item: Item;
      if (kind === 'stations') {
        if (before && !base.enabled && db.prepare(`SELECT 1 FROM dispatch_plans p JOIN catalog_items t ON t.id=p.trip_id JOIN catalog_items r ON r.id=json_extract(t.body,'$.routeId') JOIN json_each(r.body,'$.stationIds') s WHERE s.value=? AND p.end_at>=? LIMIT 1`).get(id!, new Date().toISOString())) throw new ConflictException('站点关联未结束的调度安排，停用需专门的变更流程');
        item = {
          ...base,
          ...stationCoordinates(data),
          name: str(data.name, '站点名称', 40),
          city: str(data.city ?? (before as Station)?.city ?? '', '城市', 40, false),
          address: str(data.address ?? '', '集合地址', 160, false),
          guidance: str(data.guidance ?? '', '站点指引', 500, false),
        };
        if (this.all<Station>('stations').some(s => !s.deleted && s.id !== id && s.name === (item as Station).name && (s.city ?? '') === (item as Station).city)) throw new ConflictException('站点名称已存在，请直接编辑原站点');
      } else if (kind === 'routes') {
        if (!Array.isArray(data.stationIds) || data.stationIds.length < (data.draftOnly === true && !base.enabled ? 1 : 2) || data.stationIds.length > 30 || data.stationIds.some(s => typeof s !== 'string') || new Set(data.stationIds).size !== data.stationIds.length) fail('线路须包含 2 至 30 个不重复且按行驶顺序排列的站点');
        const stationIds = data.stationIds as string[];
        if (before?.enabled && !base.enabled && data.draftOnly !== true && db.prepare(
          `SELECT 1 FROM dispatch_plans p JOIN catalog_items t ON t.id=p.trip_id
           WHERE json_extract(t.body,'$.routeId')=? AND p.end_at>=? LIMIT 1`
        ).get(id!, new Date().toISOString())) throw new ConflictException('线路有关联调度安排，请使用下架停止新售');
        const stations = stationIds.map(s => this.get<Station>('stations', s));
        rejectArchived(stations);
        if (base.enabled && stations.some(s => !s.enabled)) fail('请先启用线路中的所有站点');
        const intervalFares = (data.intervalFares ?? []) as IntervalFare[]; validateFares(stationIds, intervalFares);
        item = { ...base, name: str(data.name, '线路名称', 60), stationIds, intervalFares,
          ...routeFields(before as Route | null, data, stationIds, intervalFares, base.enabled) };
      } else {
        const routeId = str(data.routeId, '所属线路', 80);
        const current = this.get<Route>('routes', routeId);
        const route = before && (before as Trip).routeId === routeId ? tripRoute(current, before as Trip) : current;
        if (route.deleted) throw new ConflictException('线路已删除');
        if (base.enabled && (!route.enabled || route.stationIds.some(s => !this.get<Station>('stations', s).enabled))) fail('请先启用所属线路和全部站点');
        const stopTimes = data.stopTimes as StopTime[] | undefined;
        if (before) requireRunningTrip(db,id!);
        if (before && (!base.enabled || JSON.stringify((before as Trip).stopTimes)!==JSON.stringify(stopTimes) || (before as Trip).routeId!==routeId)
          && db.prepare('SELECT 1 FROM dispatch_plans WHERE trip_id=? AND julianday(end_at) >= julianday(?)')
            .get(id!, new Date(Date.now()).toISOString())) throw new ConflictException('班次已有调度安排，时刻、线路或停用需专门的变更流程');
        if (stopTimes) validateSchedule(route.stationIds, stopTimes);
        if (before && (JSON.stringify((before as Trip).stopTimes) !== JSON.stringify(stopTimes) || (before as Trip).routeId !== routeId) && db.prepare('SELECT 1 FROM bus_orders WHERE json_extract(body, \'$.selection.tripId\') = ? LIMIT 1').get(id!)) throw new ConflictException('班次已有订单，时刻或线路变更需待专门的变更处理流程');
        const departureAt = timestamp(stopTimes?.[0].departureAt ?? data.departureAt, '发车时间'), cutoffAt = stopTimes ? new Date(Date.parse(departureAt)-cutoffBeforeDeparture()+28800000).toISOString().slice(0,19)+'+08:00' : timestamp(data.cutoffAt, '截止时间');
        if (Date.parse(cutoffAt) >= Date.parse(departureAt)) fail('截止时间必须早于发车时间');
        const previous = before as Trip | null;
        const unchangedSchedule = previous?.enabled && previous.routeId === routeId
          && departureAt === previous.departureAt && cutoffAt === previous.cutoffAt
          && JSON.stringify(previous.stopTimes) === JSON.stringify(stopTimes);
        if (base.enabled && !unchangedSchedule && (Date.parse(stopTimes?.[stopTimes.length-2]?.departureAt ?? departureAt)-cutoffBeforeDeparture() <= Date.now())) fail('启用班次须在未来，截止时间尚未到达');
        item = { ...base, routePlan: captureRoute(route), routeId, departureAt, cutoffAt, fareFen: integer(data.fareFen, '全程参考价（分）', 0, 10000000), capacity: integer(data.capacity, '计划容量', 1, 200), ...(stopTimes ? {stopTimes} : {}) };
        if (before) {
          const assigned = db.prepare(`SELECT r.body FROM dispatch_plans p JOIN dispatch_resources r ON r.id=p.vehicle_id AND r.kind='vehicles' WHERE p.trip_id=?`).get(id!);
          if (assigned && (item as Trip).capacity > JSON.parse(String(assigned.body)).seats) throw new ConflictException('班次容量不能超过已安排车辆的乘客座位数');
        }
        if (before && segmentInventory(db, id!, route.stationIds, (item as Trip).capacity)
          .some(segment => segment.occupied > (item as Trip).capacity)) throw new ConflictException('容量低于最高区间占座数');
      }
      if (kind === 'trips') {
        (item as Trip).vehiclePlate = vehiclePlate(data.vehiclePlate ?? (before as Trip | null)?.vehiclePlate);
      }
      setCatalogState(before, item, data.salesPaused, data.hiddenFromPublic, data.publicBookingEnabled);
      if (kind === 'routes' && data.draftOnly === true && !base.enabled) item = saveRouteDraft(before as Route | null, item as Route);
      if (kind === 'trips') {
        assertTripSlot(item as Trip, this.all<Trip>('trips'), before as Trip | null);
      }
      if (before?.enabled && !item.enabled) {
        const routes = this.all<Route>('routes');
        const trips = liveTripsFor(kind, before.id, routes, this.all<Trip>('trips'));
        for (const trip of trips) {
          const route = routes.find(candidate => candidate.id === trip.routeId)!;
          ensureMayDeactivate(segmentInventory(db, trip.id, route.stationIds, trip.capacity)
            .some(segment => segment.occupied > 0));
          const pending = db.prepare(`
            SELECT 1 FROM bus_orders
            WHERE json_extract(body, '$.selection.tripId')=? AND json_extract(body, '$.status') IN ('SUBMITTED','REVIEW')
            LIMIT 1`).get(trip.id);
          const ticket = db.prepare(`
            SELECT 1 FROM bus_tickets t JOIN bus_orders o ON o.id=t.order_id
            LEFT JOIN bus_ticket_releases r ON r.ticket_id=t.id
            WHERE json_extract(o.body, '$.selection.tripId')=? AND r.ticket_id IS NULL LIMIT 1`).get(trip.id);
          ensureMayDeactivate(!!pending || !!ticket);
        }
      }
      this.write(kind, item, actor, before);
      db.exec('COMMIT');
      return item;
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  schedulePreview(value: unknown) {
    return this.transaction(() => previewSchedule(scheduleInput(value), this.all<Route>('routes'),
      this.all<Station>('stations'), this.all<Trip>('trips')));
  }
  scheduleResult(actor: string, key: string) {
    return localScheduleResult(this.db(), actor, key);
  }
  schedulePublish(value: unknown, actor: string) {
    return this.transaction(db => localSchedulePublish(db, {
      routes: this.all<Route>('routes'), stations: this.all<Station>('stations'), trips: this.all<Trip>('trips'),
    }, value, actor, trip => this.write('trips', trip, actor, null)));
  }
  publicRoutes() {
    const { stations, routes, trips } = this.overview();
    return {
      dataMode: 'local-persisted-demo',
      paymentEnabled: false,
      today: chinaDate(),
      endDate: chinaDate(presaleEnd(Date.now())),
      routes: routes.filter(route => route.available && !route.hiddenFromPublic).map(route => {
        const paused = route.salesPaused || route.stationIds.some(id => stations.find(station => station.id === id)?.salesPaused);
        const directory = directoryPlan(route, trips);
        const offers = trips.filter(trip => !paused && trip.routeId === route.id && trip.enabled && !trip.salesPaused)
          .map(trip => {
            const plan = tripRoute(route, trip);
            return (plan.intervalFares ?? []).map(fare => sale(plan.stationIds, trip.stopTimes,
              plan.intervalFares, fare.fromId, fare.toId)).filter(offer => offer !== null);
          })
          .filter(offer => offer.length > 0);
        return {
          id: route.id,
          name: route.name,
          stations: directory.stationIds.flatMap(id => stations.filter(station => station.id === id)),
          intervalFares: directory.intervalFares, historicalDirections: directory.historicalDirections,
          nextDate: offers.flatMap(trip => trip.map(offer => offer.boardingDate)).sort()[0] || '',
          tripCount: offers.length,
        };
      }),
    };
  }
  query(routeId: string, date: unknown, from: unknown, to: unknown) {
    const route = this.publicRoutes().routes.find(r => r.id === routeId);
    if (!route) throw new NotFoundException('线路已停用或站点不可用，请返回刷新');
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date || date < chinaDate() || date > chinaDate(presaleEnd(Date.now()))) fail('请选择预售窗口内的有效日期');
    const start = route.stations.findIndex(s => s.id === from), end = route.stations.findIndex(s => s.id === to);
    if (start < 0 || end < 0 || (end <= start && !route.historicalDirections.some(([a,b]) => a === from && b === to))) fail('上车站须在下车站之前，请按线路方向选择');
    const source = this.get<Route>('routes', routeId);
    const trips = this.all<Trip>('trips').filter(t => t.routeId === routeId && t.enabled && !t.archivedAt && !t.suspension && !tripSuspended(this.db(), t.id)).flatMap(t=>{
      const plan = tripRoute(source, t);
      const offer=sale(plan.stationIds,t.stopTimes,plan.intervalFares,String(from),String(to));
      const salesPaused = !!(t.salesPaused || source.salesPaused || route.stations.some(station => station.salesPaused));
      return offer && offer.boardingDate===date ? [{id:t.id,...offer,salesPaused,bookingEnabled:!salesPaused,vehiclePlate:t.vehiclePlate || '',originDepartureAt:t.departureAt,remaining:Math.min(...segmentInventory(this.db(),t.id,plan.stationIds,t.capacity).slice(plan.stationIds.indexOf(String(from)),plan.stationIds.indexOf(String(to))).map(s=>s.remaining))}] : [];
    }).sort((a,b)=>a.departureAt.localeCompare(b.departureAt));
    return {route,date,from,to,trips,paymentEnabled:false,dataMode:'local-persisted-demo'};
  }
}
