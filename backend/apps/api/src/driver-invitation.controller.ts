import { Body, Controller, Get, Header, Headers, Post, Req, UseFilters } from '@nestjs/common';
import { CloudCatalogService } from './cloud-catalog.service.js';
import { changeDriver } from './driver-roster.js';
import { DriverInvitationService } from './driver-invitation.service.js';
import { AdminBusinessErrors } from './admin-business-errors.js';
import type { AdminRequest } from './admin-http.js';

@Controller('admin/driver-invitations')
@UseFilters(AdminBusinessErrors)
export class AdminDriverInvitationController {
  constructor(private readonly service: DriverInvitationService, private readonly catalog: CloudCatalogService) {}
  @Post('manage')
  @Header('Cache-Control', 'no-store')
  async manage(@Req() req: AdminRequest, @Body() body: unknown) {
    await this.service.authorizeManagement(req);
    return changeDriver(this.catalog, req, body);
  }
  @Get('carriers')
  @Header('Cache-Control', 'no-store')
  carriers(@Req() req: AdminRequest) { return this.service.carriers(req); }
  @Post()
  @Header('Cache-Control', 'no-store')
  issue(@Req() req: AdminRequest, @Body() body: unknown) { return this.service.issue(req, body); }
}

@Controller('driver-invitations')
export class DriverInvitationController {
  constructor(private readonly service: DriverInvitationService) {}
  @Post('claim')
  @Header('Cache-Control', 'no-store')
  claim(@Headers('authorization') header: string | undefined, @Body() body: unknown) {
    return this.service.claim(header, body);
  }
}
