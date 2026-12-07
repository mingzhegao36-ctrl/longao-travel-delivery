import { Body, Controller, Get, Header, HttpCode, Param, Post, Req, UseFilters } from '@nestjs/common';
import { AdminErrors, type AdminRequest } from './admin-http.js';
import { AdminRecoveryService } from './admin-recovery.service.js';
import { AdminCredentialService } from './admin-credential.service.js';
import { AdminOwnerService } from './admin-owner.service.js';

@Controller()
@UseFilters(AdminErrors)
export class AdminRecoveryController {
  constructor(private readonly recovery: AdminRecoveryService,
    private readonly credential: AdminCredentialService, private readonly owner: AdminOwnerService) {}

  @Post('admin-auth/activate')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  activate(@Req() req: AdminRequest, @Body() body: unknown) {
    return this.credential.complete(req, body, true);
  }

  @Post('admin-auth/reset')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  reset(@Req() req: AdminRequest, @Body() body: unknown) {
    return this.credential.complete(req, body, false);
  }

  @Post('admin-auth/recovery/owner-confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  confirm(@Req() req: AdminRequest, @Body() body: unknown) { return this.owner.confirm(req, body); }

  @Post('admin/staff/:staffId/recovery')
  @Header('Cache-Control', 'no-store')
  create(@Req() req: AdminRequest, @Param('staffId') id: string, @Body() body: unknown) {
    return this.recovery.create(req, id, body);
  }

  @Get('admin/recovery/:requestId')
  @Header('Cache-Control', 'no-store')
  read(@Req() req: AdminRequest, @Param('requestId') id: string) { return this.recovery.read(req, id); }

  @Post('admin/recovery/:requestId/approvals')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  approve(@Req() req: AdminRequest, @Param('requestId') id: string, @Body() body: unknown) {
    return this.recovery.approve(req, id, body);
  }

  @Post('admin/recovery/:requestId/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  cancel(@Req() req: AdminRequest, @Param('requestId') id: string, @Body() body: unknown) {
    return this.recovery.cancel(req, id, body);
  }

  @Post('admin/staff/:staffId/identity-links')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  bind(@Req() req: AdminRequest, @Param('staffId') id: string, @Body() body: unknown) {
    return this.owner.bind(req, id, body);
  }
}
