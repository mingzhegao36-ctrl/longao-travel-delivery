import { Body, Controller, Get, Header, Headers, Param, Post, Query, Req, UseFilters } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { CloudSupportService } from './cloud-support.service.js';
import { AdminBusinessErrors } from './admin-business-errors.js';
import type { AdminRequest } from './admin-http.js';

@Controller('support')
@UseFilters(AdminBusinessErrors)
export class CloudSupportController {
  constructor(private readonly auth: AuthService, private readonly service: CloudSupportService) {}
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Headers('authorization') h: string | undefined, @Query('after') after?: string) {
    return this.service.list({ user: await this.auth.authenticate(h) }, after);
  }
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async detail(@Headers('authorization') h: string | undefined, @Param('id') id: string) {
    return this.service.detail({ user: await this.auth.authenticate(h) }, id);
  }
  @Post()
  @Header('Cache-Control', 'no-store')
  async create(@Headers('authorization') h: string | undefined, @Body() body: unknown) {
    return this.service.save({ user: await this.auth.authenticate(h) }, undefined, body);
  }
  @Post(':id/reply')
  @Header('Cache-Control', 'no-store')
  async reply(@Headers('authorization') h: string | undefined, @Param('id') id: string, @Body() body: unknown) {
    return this.service.save({ user: await this.auth.authenticate(h) }, id, body);
  }
}

@Controller('admin/support')
@UseFilters(AdminBusinessErrors)
export class AdminSupportController {
  constructor(private readonly service: CloudSupportService) {}
  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Req() req: AdminRequest, @Query('after') after?: string) { return this.service.list({ web: req }, after); }
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  detail(@Req() req: AdminRequest, @Param('id') id: string) { return this.service.detail({ web: req }, id); }
  @Post(':id/reply')
  @Header('Cache-Control', 'no-store')
  reply(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: unknown) { return this.service.save({ web: req }, id, body); }
}
