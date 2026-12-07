import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query, Req, UseFilters } from '@nestjs/common';
import { AdminStaffService } from './admin-staff.service.js';
import { AdminErrors } from './admin-http.js';
import type { AdminRequest } from './admin-http.js';

@Controller('admin')
@UseFilters(AdminErrors)
export class AdminStaffController {
  constructor(private readonly staff: AdminStaffService) {}

  @Get('staff')
  @Header('Cache-Control', 'no-store')
  list(@Req() req: AdminRequest, @Query() query: unknown) { return this.staff.list(req, query); }

  @Get('staff/:staffId')
  @Header('Cache-Control', 'no-store')
  detail(@Req() req: AdminRequest, @Param('staffId') id: string) { return this.staff.detail(req, id); }

  @Post('staff')
  @Header('Cache-Control', 'no-store')
  create(@Req() req: AdminRequest, @Body() body: unknown) { return this.staff.create(req, body); }

  @Post('staff/:staffId/disable')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  disable(@Req() req: AdminRequest, @Param('staffId') id: string, @Body() body: unknown) {
    return this.staff.status(req, id, body, false);
  }

  @Post('staff/:staffId/enable')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  enable(@Req() req: AdminRequest, @Param('staffId') id: string, @Body() body: unknown) {
    return this.staff.status(req, id, body, true);
  }

  @Post('staff/:staffId/activation-invitation')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  invite(@Req() req: AdminRequest, @Param('staffId') id: string, @Body() body: unknown) {
    return this.staff.invite(req, id, body);
  }

  @Put('staff/:staffId/permissions')
  @Header('Cache-Control', 'no-store')
  permissions(@Req() req: AdminRequest, @Param('staffId') id: string, @Body() body: unknown) {
    return this.staff.permissions(req, id, body);
  }

  @Get('operations/by-request/:key')
  @Header('Cache-Control', 'no-store')
  operation(@Req() req: AdminRequest, @Param('key') key: string, @Query() query: unknown) {
    return this.staff.operation(req, key, query);
  }
}
