import { Body, Controller, Get, Header, Post, Req, UseFilters } from '@nestjs/common';
import { DatabaseService } from './database.service.js';
import { CloudContentService } from './cloud-content.service.js';
import { AdminBusinessErrors } from './admin-business-errors.js';
import { session } from './admin-session.js';
import { requireBusiness } from './admin-business-policy.js';
import type { AdminRequest } from './admin-http.js';

@Controller('admin/content')
@UseFilters(AdminBusinessErrors)
export class AdminContentController {
  constructor(private readonly db: DatabaseService, private readonly content: CloudContentService) {}
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Req() req: AdminRequest) {
    requireBusiness((await session(this.db, req)).principal, ['admin.content.publish']);
    const result = await this.content.list(false);
    await session(this.db, req);
    return result;
  }
  @Post()
  @Header('Cache-Control', 'no-store')
  save(@Req() req: AdminRequest, @Body() body: unknown) { return this.content.save(req, body); }
}
