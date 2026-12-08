import { BadRequestException, ConflictException } from '@nestjs/common';
import { routePublicSalesEnabled } from './bus-booking-access.js';
import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from './database.service.js';
import type { Route, Trip } from './catalog.service.js';
import { prepareCatalogItem } from './cloud-catalog-mutation.js';
import type { CatalogRow } from './catalog-operation-policy.js';
import { previewSchedule, scheduleHash, scheduleInput, scheduleTrip } from './catalog-schedule.js';
import { scheduleData } from './catalog-schedule-store.js';

interface Issue { sheet: string; row: number; field: string; message: string }
export async function importCatalog(tx: SqlExecutor, appid: string, rows: CatalogRow[], actor: string,
  kind: 'routes' | 'trips', records: unknown, confirm: unknown) {
  if (!Array.isArray(records) || !records.length || records.length > 1000) {
    throw new BadRequestException('导入文件须包含 1 至 1000 条业务记录');
  }
  const digest = scheduleHash([kind, records]);
  const batchId = [digest.slice(0,8), digest.slice(8,12), digest.slice(12,16), digest.slice(16,20), digest.slice(20,32)].join('-');
  const receipt = await tx.query<{ after_json: { digest: string } }>(
    "SELECT after_json FROM cloud_catalog_audit WHERE appid=$1 AND kind='import-batch' AND item_id=$2 LIMIT 1",
    [appid, batchId],
  );
  if (receipt.rows[0]?.after_json.digest === digest) {
    return { token: digest, errors: [], createCount: 0, existingCount: records.length, committed: confirm !== undefined };
  }
  const sheet = kind === 'routes' ? '线路' : '班次';
  const created: (Route | Trip)[] = [];
  const errors: Issue[] = [];
  const data = scheduleData(rows);
  const statuses: string[] = [];
  for (const [index, value] of records.entries()) {
    const row = index + 2;
    let field = '线路';
    try {
      if (!value || typeof value !== 'object') throw new Error('数据格式无效');
      if (kind === 'routes') {
        const { name, stationIds, intervalFares, travelMinutes } = value;
        if (!Array.isArray(travelMinutes)) throw new Error('缺少逐站行程时间');
        const body = { name, stationIds, intervalFares, travelMinutes, publicBookingEnabled: false };
        const { item } = await prepareCatalogItem(tx, appid, rows, 'routes', undefined, body, false);
        const route = item as Route;
        const signature = (r: Route) => scheduleHash([r.name, r.stationIds, r.travelMinutes,
          (r.intervalFares ?? []).map(f => [f.fromId, f.toId, f.fareFen]).sort()]);
        if (data.routes.some(r => !r.deleted && signature(r) === signature(route))) {
          statuses.push('EXISTS');
          continue;
        }
        data.routes.push(route);
        created.push(route);
      } else {
        const route = data.routes.find(r => r.id === value.routeId && !r.deleted && r.enabled &&
          !r.hiddenFromPublic && !r.salesPaused && routePublicSalesEnabled(r));
        if (!route) throw new Error('线路已下架或不存在');
        const offsets = route.travelMinutes ?? data.trips.filter(t => t.routeId === route.id &&
          t.stopTimes?.length === route.stationIds.length &&
          t.stopTimes.every((stop, i) => stop.stationId === route.stationIds[i]))
          .sort((a,b) => b.departureAt.localeCompare(a.departureAt))[0]?.stopTimes
          ?.map((stop, i, stops) => (Date.parse(stop.arrivalAt) - Date.parse(stops[0].departureAt)) / 60000);
        if (!offsets) throw new Error('请先在线路管理填写各站行程时间');
        field = '始发日期 / 发车时刻 / 座位数';
        const input = scheduleInput({
          routeId: route.id, startDate: value.date, endDate: value.date, departures: [value.time],
          capacity: value.capacity, stopOffsets: route.stationIds.map((stationId, i) =>
            ({ stationId, arrivalMinutes: offsets[i], departureMinutes: offsets[i] })),
        });
        const candidate = previewSchedule(input, [route], data.stations, data.trips).candidates[0];
        if (candidate.status === 'EXISTS') {
          statuses.push('EXISTS');
          continue;
        }
        if (candidate.status !== 'CREATE') throw new Error(candidate.reason ?? '该时刻已截售');
        const trip = scheduleTrip(input, candidate, route, randomUUID());
        data.trips.push(trip);
        created.push(trip);
      }
      statuses.push('CREATE');
    } catch (error) {
      statuses.push('INVALID');
      errors.push({ sheet, row, field, message: error instanceof Error ? error.message : '格式错误' });
    }
  }
  const token = scheduleHash([kind, records, statuses, created.map(item =>
    'routeId' in item ? [item.routeId, item.routePlan, item.stopTimes, item.capacity] : item.stationIds)]);
  if (confirm !== undefined && created.length && confirm !== token) throw new ConflictException('目录或班次已变化，请重新预览');
  if (confirm !== undefined && !errors.length) {
    for (const item of created) {
      const body = JSON.stringify(item);
      await tx.query('INSERT INTO cloud_catalog_items(appid,kind,id,body) VALUES($1,$2,$3,$4)', [appid, kind, item.id, body]);
      await tx.query(`INSERT INTO cloud_catalog_audit(appid,actor_id,kind,item_id,before_json,after_json)
        VALUES($1,$2,$3,$4,NULL,$5)`, [appid, actor, kind, item.id, body]);
    }
    await tx.query(`INSERT INTO cloud_catalog_audit(appid,actor_id,kind,item_id,before_json,after_json)
      VALUES($1,$2,'import-batch',$3,NULL,$4)`, [appid, actor, batchId, JSON.stringify({ digest })]);
  }
  return { token, errors, createCount: created.length, existingCount: statuses.filter(s => s === 'EXISTS').length,
    committed: confirm !== undefined && !errors.length };
}
