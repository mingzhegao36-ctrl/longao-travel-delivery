import { Body, Controller, ForbiddenException, Get, Header, Headers, Inject, Param, Post } from '@nestjs/common';
import { AuthService, demoEnabled } from './auth.service.js';
import { CheckinService } from './checkin.service.js';
import { CloudCheckinService } from './cloud-checkin.service.js';

@Controller('checkin')
export class CheckinController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(CheckinService) private readonly local: CheckinService,
    @Inject(CloudCheckinService) private readonly cloud: CloudCheckinService,
  ) {}
  private get service() { return demoEnabled() ? this.local : this.cloud; }
  @Get()
  @Header('Cache-Control', 'no-store')
  async board(@Headers('authorization') h?: string) {
    return this.service.board(await this.auth.authenticate(h));
  }
  @Post('trips/:id/plan')
  @Header('Cache-Control', 'no-store')
  async plan(@Headers('authorization') h: string | undefined, @Param('id') id: string, @Body() body: unknown) {
    const p = await this.auth.authenticate(h);
    if (demoEnabled()) throw new ForbiddenException('本地演示模式请通过调度中心管理班次安排');
    return this.cloud.plan(p, id, body);
  }
  @Post('trips/:id/grants')
  @Header('Cache-Control', 'no-store')
  async grant(@Headers('authorization') h: string | undefined, @Param('id') id: string, @Body() body: unknown) {
    return this.service.grant(await this.auth.authenticate(h), id, body);
  }
  @Post('trips/:id/inspect')
  @Header('Cache-Control', 'no-store')
  async inspect(@Headers('authorization') h: string | undefined, @Param('id') id: string, @Body() body: unknown) {
    return this.service.inspect(await this.auth.authenticate(h), id, body);
  }
  @Post('trips/:id/confirm')
  @Header('Cache-Control', 'no-store')
  async confirm(@Headers('authorization') h: string | undefined, @Param('id') id: string, @Body() body: unknown) {
    return this.service.checkIn(await this.auth.authenticate(h), id, body);
  }
  @Get('trips/:id/results/:key')
  @Header('Cache-Control', 'no-store')
  async result(@Headers('authorization') h: string | undefined, @Param('id') id: string, @Param('key') key: string) {
    return this.service.result(await this.auth.authenticate(h), id, key);
  }
  @Get('trips/:id/history')
  @Header('Cache-Control', 'no-store')
  async history(@Headers('authorization') h: string | undefined, @Param('id') id: string) {
    return this.service.history(await this.auth.authenticate(h), id);
  }
}
