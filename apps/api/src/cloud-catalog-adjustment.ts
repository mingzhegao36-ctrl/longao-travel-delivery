import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { SqlExecutor } from './database.service.js';
import type { CatalogRow } from './catalog-operation-policy.js';
import type { Trip, Route, Station } from './catalog.service.js';
import { cloudSegments } from './cloud-bus-storage.js';
import { readTripImpactChecks } from './cloud-ticketing-read-port.js';
import { checkImpactVersion, impactSnapshot } from './catalog-impact.js';
import { adjustmentContext, previewAdjustment, saveInput, checkReplay, newPlan, type ChangePlan } from './catalog-adjustment.js';

export async function tripImpact(tx: SqlExecutor, appid: string, rows: CatalogRow[], id: string, version: unknown) {
  const trip = rows.find(r => r.kind === 'trips' && r.body.id === id)?.body as Trip | undefined;
  if (!trip) throw new NotFoundException('班次不存在');
  checkImpactVersion(version, trip);
  const route = rows.find(r => r.kind === 'routes' && r.body.id === trip.routeId)?.body as Route | undefined;
  if (!route) throw new ServiceUnavailableException('班次线路资料缺失，请先核对');
  const connected = process.env.BUS_ORDER_STORE === 'mysql';
  const checks = await readTripImpactChecks(tx, appid, id);
  const stations = rows.filter(r => r.kind === 'stations').map(r => r.body as Station);
  const segments = connected ? await cloudSegments(tx, appid, id, route.stationIds, trip.capacity) : null;
  return impactSnapshot(trip, route, stations, segments, checks, 'mysql-directory');
}

export async function catalogAdjustment(tx: SqlExecutor, appid: string, rows: CatalogRow[], id: string,
  action: 'context' | 'get' | 'preview' | 'save', input: unknown, actor: string) {
  const trip = rows.find(r => r.kind === 'trips' && r.body.id === id)?.body as Trip | undefined;
  if (!trip) throw new NotFoundException('班次不存在');
  const routes = rows.filter(r => r.kind === 'routes').map(r => r.body as Route);
  const stations = rows.filter(r => r.kind === 'stations').map(r => r.body as Station);
  const context = adjustmentContext(trip, routes, stations);
  const decode = (body: unknown): ChangePlan =>
    typeof body === 'string' ? (JSON.parse(body) as ChangePlan) : (body as ChangePlan);
  const read = async (planId: string) => {
    const { rows: planRows } = await tx.query<{ body: unknown }>(
      'SELECT body FROM cloud_trip_change_plans WHERE appid=$1 AND trip_id=$2 AND id=$3',
      [appid, id, planId],
    );
    const row = planRows[0];
    if (!row) throw new NotFoundException('草稿不存在');
    return decode(row.body);
  };
  if (action === 'get') {
    const rawPlanId = input && typeof input === 'object' ? (input as Record<string, unknown>).planId : undefined;
    const plan = await read(String(rawPlanId));
    return { plan, stale: plan.preview.sourceRevision !== context.sourceRevision };
  }
  if (action === 'context') {
    const { rows: records } = await tx.query<{ body: unknown }>(
      'SELECT body FROM cloud_trip_change_plans WHERE appid=$1 AND trip_id=$2 ORDER BY created_ms DESC,id DESC LIMIT 20',
      [appid, id],
    );
    return {
      ...context,
      plans: records.map(row => {
        const p = decode(row.body);
        return {
          id: p.id,
          reason: p.preview.proposal.reason,
          createdAt: p.createdAt,
          stale: p.preview.sourceRevision !== context.sourceRevision,
        };
      }),
    };
  }
  const saved = action === 'save' ? saveInput(input) : null;
  if (saved) {
    const { rows: priorRows } = await tx.query<{ input_hash: string; body: unknown }>(
      'SELECT input_hash,body FROM cloud_trip_change_plans WHERE appid=$1 AND actor_id=$2 AND request_key=$3',
      [appid, actor, saved.key],
    );
    const replay = checkReplay(priorRows[0], saved.inputHash);
    if (replay) {
      if (replay.tripId !== id) throw new ConflictException('保存请求属于另一班次');
      return { plan: replay, replayed: true };
    }
    if (saved.data.parentId) await read(String(saved.data.parentId));
  }
  const impact = await tripImpact(tx, appid, rows, id, String(trip.version));
  const preview = previewAdjustment(trip, routes, stations, impact, input);
  if (!saved) return preview;
  const plan = newPlan(id, actor, preview, saved.data);
  await tx.query(
    'INSERT INTO cloud_trip_change_plans(appid,id,trip_id,actor_id,request_key,input_hash,created_ms,body) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [appid, plan.id, id, actor, saved.key, saved.inputHash, Date.parse(plan.createdAt), JSON.stringify(plan)],
  );
  return { plan, replayed: false };
}
