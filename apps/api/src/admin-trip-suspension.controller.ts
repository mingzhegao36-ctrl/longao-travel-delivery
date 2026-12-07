import { Body, Controller, Get, Header, Param, Post, Req, UseFilters } from '@nestjs/common';
import { AdminBusinessErrors } from './admin-business-errors.js';
import { requireBusiness } from './admin-business-policy.js';
import { fail, header, object, text, type AdminRequest } from './admin-http.js';
import { audit, session } from './admin-session.js';
import { CloudTripSuspensionService } from './cloud-trip-suspension.service.js';

@Controller('admin/trip-suspensions')
@UseFilters(AdminBusinessErrors)
export class AdminTripSuspensionController {
  constructor(private readonly suspensions: CloudTripSuspensionService) {}

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  preview(@Req() req: AdminRequest, @Param('id') id: string) {
    return this.suspensions.preview(id, async tx => {
      const p = (await session(tx, req)).principal;
      requireBusiness(p, ['admin.catalog'], id);
      return p.staff!.staffId;
    });
  }

  @Post(':id')
  @Header('Cache-Control', 'no-store')
  confirm(@Req() req: AdminRequest, @Param('id') id: string, @Body() input: unknown) {
    const data = object(input, ['previewToken', 'reason']);
    const key = header(req, 'idempotency-key');
    const token = text(data.previewToken, 64, 64);
    const reason = text(data.reason, 1, 200);
    if (!/^[a-f0-9]{64}$/.test(token) || !/^[A-Za-z0-9_-]{16,64}$/.test(key)) fail(400, 'INVALID_REQUEST');
    return this.suspensions.confirm(id, key, token, reason, async tx => {
      const p = (await session(tx, req, true, true, true)).principal;
      requireBusiness(p, ['admin.catalog'], id);
      return p.staff!.staffId;
    }, async (tx, decision, version) => {
      const p = (await session(tx, req, true, true, true)).principal;
      requireBusiness(p, ['admin.catalog'], id);
      await audit(tx, p, 'catalog.trip.suspend', id, decision.reason, version, version + 1);
    });
  }
}
