import { Body, Controller, ForbiddenException, Get, Headers, Inject, Param, Post, Query } from '@nestjs/common';
import { AuthService, demoEnabled } from './auth.service.js';
import { CloudCatalogService } from './cloud-catalog.service.js';
import { canUse, modules } from './access.js';
import { CatalogService } from './catalog.service.js';

@Controller('catalog')
export class CatalogController {
  constructor(@Inject(CatalogService) private readonly local: CatalogService, @Inject(AuthService) private readonly auth: AuthService, @Inject(CloudCatalogService) private readonly cloud: CloudCatalogService) {}
  private get catalog() { return demoEnabled() ? this.local : this.cloud; }
  private async admin(header?: string) {
    const principal = await this.auth.authenticate(header);
    if (!canUse(principal, modules.find(m => m.key === 'catalog')!)) throw new ForbiddenException('仅有线路运营权限的管理员可维护数据');
    return principal.identity.id;
  }
  @Get('routes') routes() { return this.catalog.publicRoutes(); }
  @Get('routes/:id/trips') query(@Param('id') id: string, @Query('date') date: unknown, @Query('from') from: unknown, @Query('to') to: unknown) { return this.catalog.query(id, date, from, to); }
  @Get('admin') async overview(@Headers('authorization') header?: string) { await this.admin(header); return this.catalog.overview(); }
  @Get('admin/trips/:id/impact') async impact(@Headers('authorization') header:string|undefined,@Param('id') id:string,@Query('version') version:unknown) { await this.admin(header); return this.catalog.impact(id,version); }
  @Get('admin/trips/:id/adjustment') async adjustmentContext(@Headers('authorization') header:string|undefined,@Param('id') id:string) {await this.admin(header);return this.catalog.adjustment(id,'context');}
  @Get('admin/trips/:id/change-plans/:planId') async changePlan(@Headers('authorization') header:string|undefined,@Param('id') id:string,@Param('planId') planId:string) {await this.admin(header);return this.catalog.adjustment(id,'get',{planId});}
  @Post('admin/trips/:id/adjustment/preview') async adjustmentPreview(@Headers('authorization') header:string|undefined,@Param('id') id:string,@Body() body:unknown) {await this.admin(header);return this.catalog.adjustment(id,'preview',body);}
  @Post('admin/trips/:id/change-plans') async saveChangePlan(@Headers('authorization') header:string|undefined,@Param('id') id:string,@Body() body:unknown) {const actor=await this.admin(header);return this.catalog.adjustment(id,'save',body,actor);}
  @Post('admin/schedule/preview')
  async schedulePreview(@Headers('authorization') header: string | undefined, @Body() body: unknown) {
    await this.admin(header);
    return this.catalog.schedulePreview(body);
  }
  @Post('admin/schedule/publish')
  async schedulePublish(@Headers('authorization') header: string | undefined, @Body() body: unknown) {
    return this.catalog.schedulePublish(body, await this.admin(header));
  }
  @Get('admin/schedule/results/:key')
  async scheduleResult(@Headers('authorization') header: string | undefined, @Param('key') key: string) {
    return this.catalog.scheduleResult(await this.admin(header), key);
  }
  @Post('admin/:kind') async create(@Headers('authorization') header: string | undefined, @Param('kind') kind: string, @Body() body: unknown) { const actor = await this.admin(header); return this.catalog.save(kind, undefined, body, actor); }
  @Post('admin/:kind/:id') async update(@Headers('authorization') header: string | undefined, @Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown) { const actor = await this.admin(header); return this.catalog.save(kind, id, body, actor); }
}
