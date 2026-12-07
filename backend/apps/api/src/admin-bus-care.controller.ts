import { Body, Controller, Get, Header, Param, Post, Req, UseFilters } from '@nestjs/common';
import { DatabaseService } from './database.service.js';
import { CloudBusCareService } from './cloud-bus-care.service.js';
import { AdminBusinessErrors } from './admin-business-errors.js';
import type { AdminRequest } from './admin-http.js';
import { session } from './admin-session.js';

@Controller('admin/bus-care')
@UseFilters(AdminBusinessErrors)
export class AdminBusCareController {
  constructor(private readonly db: DatabaseService, private readonly care: CloudBusCareService) {}
  @Get()
  @Header('Cache-Control', 'no-store')
  async board(@Req() req: AdminRequest) {
    return this.care.board((await session(this.db, req)).principal);
  }
  @Post('incidents')
  @Header('Cache-Control', 'no-store')
  async incident(@Req() req: AdminRequest, @Body() body: unknown) {
    return this.care.incident((await session(this.db, req, true)).principal, body);
  }
  @Post()
  @Header('Cache-Control', 'no-store')
  async propose(@Req() req: AdminRequest, @Body() body: unknown) {
    return this.care.propose((await session(this.db, req, true)).principal, body);
  }
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async detail(@Req() req: AdminRequest, @Param('id') id: string) {
    return this.care.detail((await session(this.db, req)).principal, id);
  }
  @Post(':id/execute')
  @Header('Cache-Control', 'no-store')
  async execute(@Req() req: AdminRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.care.execute((await session(this.db, req, true)).principal, id, body, req);
  }
  @Post(':id/recover')
  @Header('Cache-Control', 'no-store')
  async recover(@Req() req: AdminRequest, @Param('id') id: string) {
    return this.care.recover((await session(this.db, req, true)).principal, id);
  }
}
