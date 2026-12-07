import { Body, Controller, Get, Header, Param, Post, Query, Req, UseFilters } from '@nestjs/common';
import { AdminBusinessErrors } from './admin-business-errors.js';
import type { AdminRequest } from './admin-http.js';
import { AdminUsersService } from './admin-users.service.js';

@Controller('admin/users')
@UseFilters(AdminBusinessErrors)
export class AdminUsersController {
  constructor(private readonly users: AdminUsersService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Req() req: AdminRequest, @Query() q: unknown) {
    return this.users.list(req, q);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  detail(@Req() req: AdminRequest, @Param('id') id: string) {
    return this.users.detail(req, id);
  }

  @Post(':id/profile')
  @Header('Cache-Control', 'no-store')
  profile(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.users.write(req, id, 'profile', body);
  }

  @Post(':id/status')
  @Header('Cache-Control', 'no-store')
  status(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.users.write(req, id, 'status', body);
  }
}
