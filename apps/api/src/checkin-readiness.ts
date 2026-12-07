import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { SqlExecutor } from './database.service.js';
import type { CheckinItems } from './cloud-checkin-arrange.js';
import { planIdentitiesMatch, loadCloudIdentities, matchesPlan, qualifiedDriverChoices } from './cloud-checkin-identity.js';
import {
  checkinCatalogToken, checkPlanCatalog, parseJson, readCloudPlan, resolveTripStops, type CloudCheckinGrant,
} from './cloud-checkin-policy.js';
import { digest } from './cloud-ticket-store.js';

export async function checkinReadiness(tx: SqlExecutor, appid: string, items: CheckinItems, id: string, owner: boolean) {
  const current = resolveTripStops(items, id);
  if (current.trip.suspension) throw new ConflictException('该班次已停运');
  const plan = await readCloudPlan(tx, appid, id);
  const rows = (await tx.query<{ body: unknown }>(
    'SELECT body FROM cloud_checkin_grants WHERE appid=$1 AND trip_id=$2 ORDER BY user_id,role', [appid, id],
  )).rows;
  const grants = rows.map(row => parseJson<CloudCheckinGrant>(row.body));
  const ids = [...new Set([plan?.driverAccountId, plan?.merchantAccountId, ...grants.map(g => g.userId)]
    .filter((value): value is string => Boolean(value)))];
  const users = await loadCloudIdentities(tx, appid, owner ? undefined : ids);
  const byId = new Map(users.map(u => [u.id, u]));
  let issue = plan ? '' : '尚未安排核销司机';
  if (plan) {
    try {
      checkPlanCatalog(plan, items);
      const driver = byId.get(plan.driverAccountId || '');
      const carrier = byId.get(plan.merchantAccountId || '');
      if (!planIdentitiesMatch(driver, carrier, plan)) {
        issue = '司机或承运商资格已变化';
      }
    } catch (error) {
      if (!(error instanceof ConflictException || error instanceof ForbiddenException || error instanceof NotFoundException)) throw error;
      issue = error.message;
    }
  }
  const effective = !issue && plan ? grants.filter(grant => {
    const staff = byId.get(grant.userId);
    return staff && grant.enabled && grant.planVersion === plan.version && matchesPlan(staff, grant.role, plan);
  }) : [];
  const allowedStops = new Set(current.route.intervalFares?.filter(fare => fare.fareFen > 0).map(fare => fare.fromId));
  // An interval may be withdrawn from new sales after an earlier passenger has booked.
  const occupiedOrigins = await tx.query<{ from_id: string }>(
    `SELECT DISTINCT r.from_id FROM cloud_bus_reservations r
       WHERE r.appid=$1 AND r.trip_id=$2 AND r.state IN ('HELD','SOLD') AND r.seats>0
         AND NOT EXISTS (SELECT 1 FROM cloud_bus_reservations prior
          WHERE prior.appid=r.appid AND prior.order_id=r.order_id AND prior.to_id=r.from_id)`,
    [appid, id],
  );
  for (const row of occupiedOrigins.rows) allowedStops.add(row.from_id);
  const stops = current.stops.slice(0, -1).filter(stop => allowedStops.has(stop.stationId)).map(stop => ({
    id: stop.stationId, name: stop.name, ready: effective.some(grant => grant.stationIds.includes(stop.stationId)),
  }));
  const token = digest([checkinCatalogToken(current), plan?.version || 0, stops.map(stop => stop.id),
    grants.map(grant => [grant.userId, grant.role, grant.version]), issue]);
  return {
    current, plan, grants,
    view: {
      enabled: true, canManage: owner, ready: !issue && stops.length > 0 && stops.every(stop => stop.ready),
      issue, stops, token, drivers: owner ? qualifiedDriverChoices(users, appid) : [],
      assignedDriver: owner ? plan?.driverAccountId || '' : '',
      assignedStations: owner ? effective.find(grant => grant.role === 'DRIVER')?.stationIds || [] : [],
    },
  };
}
