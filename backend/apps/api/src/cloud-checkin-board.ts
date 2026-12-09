import { manualTicketCounts } from './manual-ticket-read-port.js';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Principal } from './access.js';
import type { Route, Trip } from './catalog.service.js';
import type { CloudTicketStore } from './cloud-ticket-store.js';
import { checkinCatalogToken, checkPlanCatalog, parseJson, resolveTripStops, type CloudCheckinGrant, type CloudCheckinPlan, } from './cloud-checkin-policy.js';
import { planIdentitiesMatch, isCheckinStaff, loadCloudIdentities, matchesPlan, qualifiedDriverChoices, requireCloudActor } from './cloud-checkin-identity.js';
export function cloudCheckinBoard(store: CloudTicketStore, p: Principal) {
  return store.catalog.readSnapshot(async (tx, appid, items) => {
    const u = await requireCloudActor(tx, appid, p);
    const manage = p.role === 'ADMIN' && u.permissions.includes('admin.checkin.manage');
    if (!manage && !isCheckinStaff(u, p.role))
      throw new ForbiddenException('当前身份无核销工作台权限');
    const planRows = (await tx.query<{
      body: unknown;
    }>('SELECT body FROM cloud_checkin_plans WHERE appid=$1 ORDER BY updated_ms DESC,trip_id ASC', [appid])).rows;
    const grantRows = (await tx.query<{
      body: unknown;
    }>('SELECT body FROM cloud_checkin_grants WHERE appid=$1 ORDER BY trip_id,user_id,role', [appid])).rows;
    const plans = new Map(planRows.map(row => {
      const plan = parseJson<CloudCheckinPlan>(row.body);
      return [plan.tripId, plan];
    }));
    const grants = grantRows.map(row => parseJson<CloudCheckinGrant>(row.body));
    const ownTripIds = new Set(grants.filter(g => g.userId === u.id && g.role === p.role).map(g => g.tripId));
    const neededIds = [...new Set([...plans.values()].filter(plan => ownTripIds.has(plan.tripId))
        .flatMap(plan => [plan.driverAccountId, plan.merchantAccountId])
        .filter((id): id is string => typeof id === 'string'))];
    const users = await loadCloudIdentities(tx, appid, manage ? undefined : neededIds);
    const usersMap = new Map(users.map(person => [person.id, person]));
    usersMap.set(u.id, u);
    const trips = [];
    for (const item of items.filter(row => row.kind === 'trips')) {
      const trip = item.body as Trip;
      if (!manage && !ownTripIds.has(trip.id))
        continue;
      const plan = plans.get(trip.id);
      const route = items.find(row => row.kind === 'routes' && row.body.id === trip.routeId)?.body as Route | undefined;
      let current: ReturnType<typeof resolveTripStops> | undefined;
      let planIssue = plan ? '' : '尚未建立核销安排';
      let planReady = false;
      try {
        current = resolveTripStops(items, trip.id);
        if (plan) {
          checkPlanCatalog(plan, items);
          const driver = usersMap.get(plan.driverAccountId || '');
          const merchant = usersMap.get(plan.merchantAccountId || '');
          if (!planIdentitiesMatch(driver, merchant, plan)) {
            throw new ForbiddenException('司机归属或承运商家审核依据已失效，请重新确认安排');
          }
          planReady = true;
        }
      }
      catch (error) {
        if (!(error instanceof ConflictException || error instanceof ForbiddenException || error instanceof NotFoundException)) {
          throw error;
        }
        planIssue = error.message;
      }
      const tripGrants = grants.filter(g => g.tripId === trip.id);
      const ownGrant = tripGrants.find(g => g.userId === u.id && g.role === p.role);
      const eligible = !!plan && planReady && !!ownGrant?.enabled
        && ownGrant.planVersion === plan.version && matchesPlan(u, p.role, plan);
      if (!manage && !eligible)
        continue;
      const stops = (current?.stops || plan?.stops || []).slice(0, -1);
      trips.push({
        id: trip.id, routeName: route?.name || plan?.routeName || '线路不可用',
        tripVersion: trip.version, planVersion: plan?.version || 0,
        driverId: plan?.driverId, merchantId: plan?.merchantId,
        planReady, planIssue, canPlan: !!current,
        catalogToken: current ? checkinCatalogToken(current) : '',
        stops: stops.filter(s => manage || ownGrant!.stationIds.includes(s.stationId)),
        canCheckIn: eligible,
        grants: manage ? tripGrants.map(g => {
          const target = usersMap.get(g.userId);
          return {
            ...g, name: target?.name || g.userId,
            stationNames: g.stationIds.map(id => stops.find(s => s.stationId === id)?.name || id),
            effective: !!plan && planReady && !!target && g.enabled
              && g.planVersion === plan.version && matchesPlan(target, g.role, plan),
          };
        }) : [],
      });
    }
    const manualCounts = await manualTicketCounts(tx, appid, trips, store);
    const people = manage ? users.flatMap(person => person.roles
      .filter(role => isCheckinStaff(person, role)).map(role => ({
      id: person.id, name: person.name, role, driverId: person.driverId, merchantId: person.merchantId,
    }))) : [];
    const drivers = manage ? qualifiedDriverChoices(users, appid).map(({ accountId, ...driver }) => driver) : [];
    return {
      actorId: u.id, role: p.role, manage, trips: trips.map(trip => ({ ...trip, manualCount: manualCounts.get(trip.id) ?? 0 })), people, drivers,
      dataMode: 'mysql-checkin', scopeNote: '核销司机安排仅用于检票授权，不代表车辆资源调度或派车完成',
    };
  });
}
