import { removeCatalogTrip, type TripDeletionReceipt } from './cloud-catalog-trip-delete.js';
import { readFleetVehicles } from './fleet-policy.js';
import { BadRequestException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService, type SqlExecutor } from './database.service.js';
import { catalogKinds, type CatalogRow, type Kind, type Item } from './catalog-operation-policy.js';
import { catalogAdjustment, tripImpact } from './cloud-catalog-adjustment.js';
import { prepareCatalogItem, prepareCatalogArchive } from './cloud-catalog-mutation.js';
import { catalogOverview, buildPublicRoutes, queryRouteTrips, buildOrderSelection } from './cloud-catalog-query.js';
import { ticketSaleSettings, validatedSettings, withSaleSettings, type SaleSettings } from './ticket-sale-settings.js';
import { previewSchedule, scheduleInput } from './catalog-schedule.js';
import { cloudSchedulePublish, cloudScheduleResult, scheduleData, type ScheduleHooks } from './catalog-schedule-store.js';
import type { Station, Route, Trip } from './catalog.service.js';
import { adjustmentSchema } from './catalog-adjustment.js';
import { workflowSchema } from './trip-change-workflow.js';

type ArchiveHooks<T = Item> = {
  before(tx: SqlExecutor): Promise<T | undefined>;
  after(tx: SqlExecutor, item: T): Promise<void>;
};

export const cloudCatalogSchema = [
  workflowSchema,
  adjustmentSchema,
  `CREATE TABLE IF NOT EXISTS catalog_locks (appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_catalog_items (appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, kind VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, body JSON NOT NULL, PRIMARY KEY(appid,kind,id)) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_catalog_audit (seq BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, actor_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, kind VARCHAR(16) NOT NULL, item_id CHAR(36) NOT NULL, before_json JSON, after_json JSON NOT NULL, created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), INDEX catalog_audit_app(appid,seq)) ENGINE=InnoDB`,
];
type SettingsRow = { kind: 'sale-settings'; body: SaleSettings };

function inCatalog<T>(rows: (CatalogRow | SettingsRow)[], work: (items: CatalogRow[]) => T): T {
  const row = rows.find((entry): entry is SettingsRow => entry.kind === 'sale-settings');
  const settings = row ? validatedSettings(row.body, true) : ticketSaleSettings();
  return withSaleSettings(settings, () => work(rows.filter((entry): entry is CatalogRow => catalogKinds.includes(entry.kind as Kind))));
}

// Production directory only: no simulated seats, orders, payments or automatic seed data.
@Injectable()
export class CloudCatalogService {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}
  enabled() { return process.env.CATALOG_STORE === 'mysql' && this.db.dialect === 'mysql'; }
  private appid() {
    const appid = process.env.WECHAT_APP_ID;
    if (!this.enabled() || !appid || !/^[A-Za-z0-9_-]{1,64}$/.test(appid)) throw new ServiceUnavailableException('真实线路目录尚未配置');
    return appid;
  }
  async initialize() {
    if (this.db.dialect !== 'mysql') throw new ServiceUnavailableException('真实线路目录需要MySQL');
    for (const sql of cloudCatalogSchema) await this.db.query(sql);
  }
  // Read paths only. Each statement reads committed data independently;
  // callers must revalidate under snapshot() before committing any write.
  async read<T>(work: (executor: SqlExecutor, appid: string) => Promise<T>) {
    return work(this.db, this.appid());
  }
  async readSnapshot<T>(
    work: (executor: SqlExecutor, appid: string, items: { kind: Kind; body: Item }[]) => Promise<T>,
  ) {
    return this.read(async (executor, appid) => {
      const { rows } = await executor.query<CatalogRow | SettingsRow>(
        'SELECT kind,body FROM cloud_catalog_items WHERE appid=$1 ORDER BY kind,id',
        [appid],
      );
      return inCatalog(rows, items => work(executor, appid, items));
    });
  }
  async snapshot<T>(work: (tx: SqlExecutor, appid: string, items: {kind: Kind; body: Item}[]) => Promise<T>) {
    const appid = this.appid();
    return this.db.transaction(async tx => {
      // Acquire an exclusive lock immediately. INSERT IGNORE can take shared locks
      // on an existing key and deadlock when concurrent requests upgrade them.
      await tx.query('INSERT INTO catalog_locks(appid) VALUES($1) ON DUPLICATE KEY UPDATE appid=appid', [appid]);
      // Orders and directory writes share this lock; acquire it before any owner lock.
      await tx.query('SELECT appid FROM catalog_locks WHERE appid=$1 FOR UPDATE', [appid]);
      const { rows } = await tx.query<CatalogRow | SettingsRow>('SELECT kind,body FROM cloud_catalog_items WHERE appid=$1 ORDER BY kind,id', [appid]);
      return inCatalog(rows, items => work(tx, appid, items));
    });
  }
  async overview(includeInventory: (trip: Trip, route: Route) => boolean = () => true) {
    return this.readSnapshot((tx, appid, rows) => catalogOverview(tx, appid, rows, includeInventory));
  }
  deleteStation(id: string, version: number, actor: string, hooks: ArchiveHooks) {
    return this.archive('stations', id, version, actor, hooks);
  }
  deleteRoute(id: string, version: number, actor: string, hooks: ArchiveHooks) {
    return this.archive('routes', id, version, actor, hooks);
  }
  deleteTrip(id: string, version: number, actor: string, hooks: ArchiveHooks<TripDeletionReceipt>) {
    return this.snapshot(async (tx, appid, rows) => {
      const replay = await hooks.before(tx);
      if (replay) return replay;
      const receipt = await removeCatalogTrip(tx, appid, rows, id, version, actor);
      await hooks.after(tx, receipt);
      return receipt;
    });
  }
  private archive(kind: 'routes' | 'stations', id: string, version: number, actor: string, hooks: ArchiveHooks) {
    return this.snapshot(async (tx, appid, rows) => {
      const replay = await hooks.before(tx);
      if (replay) return replay;
      const { item, before } = await prepareCatalogArchive(tx, appid, rows, kind, id, version);
      const body = JSON.stringify(item);
      await tx.query('UPDATE cloud_catalog_items SET body=$1 WHERE appid=$2 AND kind=$3 AND id=$4', [body, appid, kind, id]);
      await tx.query('INSERT INTO cloud_catalog_audit(appid,actor_id,kind,item_id,before_json,after_json) ' +
        'VALUES($1,$2,$3,$4,$5,$6)', [appid, actor, kind, id, JSON.stringify(before), body]);
      await hooks.after(tx, item);
      return item;
    });
  }

  async impact(id: string, version: unknown) {
    return this.readSnapshot((tx, appid, rows) => this.impactIn(tx, appid, rows, id, version));
  }
  async impactIn(tx: SqlExecutor, appid: string, rows: CatalogRow[], id: string, version: unknown) {
    return tripImpact(tx, appid, rows, id, version);
  }
  async adjustment(
    id: string,
    action: 'context' | 'get' | 'preview' | 'save',
    input: unknown = {},
    actor = '',
  ) {
    const runner = action === 'save' ? this.snapshot.bind(this) : this.readSnapshot.bind(this);
    return runner((tx, appid, rows) => catalogAdjustment(tx, appid, rows, id, action, input, actor));
  }
  async save(kindValue: string, id: string | undefined, input: unknown, actor: string, hooks?: {
    dispatch?: (tx: SqlExecutor, appid: string, rows: CatalogRow[], item: Trip) => Promise<void>;
    before: (tx: SqlExecutor) => Promise<Item | undefined>;
    after: (tx: SqlExecutor, item: Item) => Promise<void>;
  }) {
    if (!catalogKinds.includes(kindValue as Kind)) throw new NotFoundException('管理类型不存在');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('请提交有效表单');
    const kind = kindValue as Kind, data = input as Record<string, unknown>;
    if (typeof data.enabled !== 'boolean') throw new BadRequestException('请选择启用状态');
    const enabled = data.enabled;
    return this.snapshot(async (tx, appid, rows) => {
      const replay = await hooks?.before(tx);
      if (replay) return replay;
      const { before, item } = await prepareCatalogItem(tx, appid, rows, kind, id, data, enabled, !!hooks?.dispatch);
      if (hooks?.dispatch) await hooks.dispatch(tx, appid, rows, item as Trip);
      const body = JSON.stringify(item);
      if (before) {
        await tx.query('UPDATE cloud_catalog_items SET body=$1 WHERE appid=$2 AND kind=$3 AND id=$4', [body, appid, kind, item.id]);
      } else {
        await tx.query('INSERT INTO cloud_catalog_items(appid,kind,id,body) VALUES($1,$2,$3,$4)', [appid, kind, item.id, body]);
      }
      await tx.query('INSERT INTO cloud_catalog_audit(appid,actor_id,kind,item_id,before_json,after_json) ' +
        'VALUES($1,$2,$3,$4,$5,$6)', [appid, actor, kind, item.id, before ? JSON.stringify(before) : null, body]);
      await hooks?.after(tx, item);
      return item;
    });
  }
  async schedulePreview(value: unknown) {
    return this.readSnapshot(async (tx, appid, rows) => {
      const input = scheduleInput(value);
      const data = scheduleData(rows);
      const vehicles = input.vehiclePlate ? await readFleetVehicles(tx, appid) : undefined;
      return previewSchedule(input, data.routes, data.stations, data.trips, Date.now(), vehicles);
    });
  }
  async scheduleResult(actor: string, key: string) {
    return this.read((tx, appid) => cloudScheduleResult(tx, appid, actor, key));
  }
  async schedulePublish(value: unknown, actor: string, hooks?: ScheduleHooks) {
    return this.snapshot((tx, appid, rows) => cloudSchedulePublish(tx, appid, scheduleData(rows), value, actor, hooks));
  }
  async publicRoutes() {
    return buildPublicRoutes(await this.overview(() => false));
  }
  async query(routeId: string, date: unknown, from: unknown, to: unknown) {
    return queryRouteTrips(this.overview.bind(this), routeId, date, from, to);
  }
  async orderSelection(tx: SqlExecutor, appid: string, rows: CatalogRow[], tripId: string, fromId: string, toId: string) {
    return buildOrderSelection(tx, appid, rows, tripId, fromId, toId);
  }
}
