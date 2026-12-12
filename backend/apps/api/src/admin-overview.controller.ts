import { Controller, Get, Header, Req, UseFilters } from '@nestjs/common';
import { DatabaseService } from './database.service.js';
import { config, fail, type AdminRequest } from './admin-http.js';
import { session } from './admin-session.js';
import { allowed } from './admin-business-policy.js';
import { AdminBusinessErrors } from './admin-business-errors.js';
import { driverRoster } from './driver-roster.js';
import { loadCloudIdentities, qualifiedDriverChoices } from './cloud-checkin-identity.js';
import { CloudTicketStore } from './cloud-ticket-store.js';
import { readOrderOverviewTotals } from './cloud-ticketing-summary-port.js';
import { readCatalogOverviewCounts } from './cloud-catalog-query.js';
import { countPassengerUsers } from './cloud-identity-read-port.js';

export function safeMetric(value: unknown): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) fail(503, 'DEPENDENCY_UNAVAILABLE');
  return number;
}
@Controller('admin')
@UseFilters(AdminBusinessErrors)
export class AdminOverviewController {
  constructor(private readonly db: DatabaseService, private readonly store: CloudTicketStore) {}

  @Get('overview')
  @Header('Cache-Control', 'no-store')
  async overview(@Req() req: AdminRequest) {
    const principal = (await session(this.db, req)).principal;
    const appid = config().appid;
    const metrics: Record<string, number | null> = {
      orders: null, paidFen: null, refundedFen: null, netPaidFen: null,
      users: null, drivers: null, routes: null, trips: null, vehicles: null,
    };
    if (principal.staff?.grants.some(grant => grant.role === 'ADMIN' && grant.permission === 'admin.orders.read')) {
      const totals = await readOrderOverviewTotals(this.db, this.store, appid, principal, safeMetric);
      metrics.orders = totals.orders;
      metrics.paidFen = totals.paidFen;
      metrics.refundedFen = totals.refundedFen;
      metrics.netPaidFen = safeMetric(metrics.paidFen - metrics.refundedFen);
    }
    if (allowed(principal, ['admin.catalog'])) {
      const rows = await readCatalogOverviewCounts(this.db, appid);
      for (const kind of ['routes', 'trips', 'vehicles']) metrics[kind] = safeMetric(rows.find(row => row.kind === kind)?.total ?? 0);
      metrics.users = safeMetric(await countPassengerUsers(this.db, appid));
    }
    if (allowed(principal, ['admin.checkin.configure'])) {
      metrics.drivers = qualifiedDriverChoices(await loadCloudIdentities(this.db, appid)).length;
    }
    await session(this.db, req);
    return { ...metrics, generatedAt: new Date().toISOString(), scope: allowed(principal, ['admin.orders.read']) ? 'PLATFORM' : 'AUTHORIZED_TRIPS' };
  }

  @Get('drivers/roster')
  @Header('Cache-Control', 'no-store')
  async roster(@Req() req: AdminRequest) {
    if (!allowed((await session(this.db, req)).principal, ['admin.checkin.configure'])) fail(403, 'PERMISSION_DENIED');
    const items = await driverRoster(this.db, config().appid);
    await session(this.db, req);
    return { items };
  }

  @Get('drivers')
  @Header('Cache-Control', 'no-store')
  async drivers(@Req() req: AdminRequest) {
    if (!allowed((await session(this.db, req)).principal, ['admin.checkin.configure'])) fail(403, 'PERMISSION_DENIED');
    const appid = config().appid;
    const items = qualifiedDriverChoices(await loadCloudIdentities(this.db, appid), appid);
    await session(this.db, req);
    return { items };
  }
}
