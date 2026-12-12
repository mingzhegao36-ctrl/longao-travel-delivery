import { DatabaseService } from './database.service.js';
import { partnerEnabled, validScene } from './bus-partners.js';
import { Body, Controller, ForbiddenException, Get, Header, Headers, Inject, Param, Post, Query } from '@nestjs/common';
import { AuthService, demoEnabled } from './auth.service.js';
import { BusOrdersService } from './bus-orders.service.js';
import { CloudBusOrdersService } from './cloud-bus-orders.service.js';

@Controller('orders/bus')
export class BusOrdersController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuthService) private readonly auth: AuthService, @Inject(BusOrdersService) private readonly local: BusOrdersService, @Inject(CloudBusOrdersService) private readonly cloud: CloudBusOrdersService) {}
  @Post('partner-scan')
  @Header('Cache-Control', 'no-store')
  async scan(@Headers('authorization') header: string | undefined, @Body('scene') scene: unknown) {
    await this.user(header);
    if (!demoEnabled() && partnerEnabled() && validScene(scene)) {
      await this.db.query(
        'UPDATE bus_partners SET last_scan_ms=$1 WHERE appid=$2 AND scene=$3 AND active=1',
        [Date.now(), process.env.WECHAT_APP_ID, scene],
      );
    }
    return {};
  }

  private get orders() { return demoEnabled() ? this.local : this.cloud; }
  private async user(header?: string) {
    const p = await this.auth.authenticate(header);
    if (p.role !== 'USER' || !p.identity.roles.includes('USER') || !p.identity.permissions.includes('own.orders')) throw new ForbiddenException('请切换到用户身份查看或提交本人订单');
    return p.identity.id;
  }
  @Header('Cache-Control', 'no-store') @Get('coupons') async coupons(@Headers('authorization') header: string | undefined) { const owner=await this.user(header);return demoEnabled()?this.local.coupons(owner):{claims:[],notice:'云端优惠尚未开放'}; }
  @Header('Cache-Control', 'no-store') @Get('selection') selection(@Query('tripId') trip: unknown, @Query('fromId') from: unknown, @Query('toId') to: unknown) { return this.orders.selection(trip, from, to); }
  @Header('Cache-Control', 'no-store') @Post('quote') async quote(@Headers('authorization') header: string | undefined, @Body() input: unknown) { return this.orders.quote(await this.user(header), input); }
  @Header('Cache-Control', 'no-store') @Post() async create(@Headers('authorization') header: string | undefined, @Body() input: unknown) { return this.orders.create(await this.user(header), input); }
  @Header('Cache-Control', 'no-store') @Get() async list(@Headers('authorization') header: string | undefined, @Query('before') before: unknown) { return this.orders.list(await this.user(header), before); }
  @Header('Cache-Control', 'no-store') @Get('by-request/:key') async byRequest(@Headers('authorization') header: string | undefined, @Param('key') key: string) { return this.orders.byRequest(await this.user(header), key); }
  @Header('Cache-Control', 'no-store') @Get(':id') async detail(@Headers('authorization') header: string | undefined, @Param('id') id: string) { return this.orders.detail(await this.user(header), id); }
  @Header('Cache-Control', 'no-store')
  @Post('by-request/:key/end')
  async endRequest(@Headers('authorization') header: string | undefined, @Param('key') key: string) {
    const owner = await this.user(header);
    return demoEnabled() ? this.local.endRequest(owner, key) : this.cloud.byRequest(owner, key, true);
  }
}
