import { Body, Controller, Get, Header, Headers, Inject, Param, Post } from '@nestjs/common';
import { CloudBusRebookingService } from './cloud-bus-rebooking.service.js';
import { AuthService, demoEnabled } from './auth.service.js';
import { BusRebookingService } from './bus-rebooking.service.js';
@Controller('rebookings')
export class BusRebookingController {
  constructor(
  @Inject(AuthService)
  private readonly auth: AuthService, 
  @Inject(BusRebookingService)
  private readonly local: BusRebookingService, 
  @Inject(CloudBusRebookingService)
  private readonly cloud: CloudBusRebookingService) { }
  private get service() { return demoEnabled() ? this.local : this.cloud; }
  @Header('Cache-Control', 'no-store')
  @Get('orders/:id')
  async context(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) { return this.service.context(await this.auth.authenticate(h), id); }
  @Header('Cache-Control', 'no-store')
  @Post('orders/:id/quote')
  async quote(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string, 
  @Body()
  b: unknown) { return this.service.quote(await this.auth.authenticate(h), id, b); }
  @Header('Cache-Control', 'no-store')
  @Post('orders/:id')
  async create(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string, 
  @Body()
  b: unknown) { return this.service.create(await this.auth.authenticate(h), id, b); }
  @Header('Cache-Control', 'no-store')
  @Get('requests/:key')
  async result(
  @Headers('authorization')
  h: string | undefined, 
  @Param('key')
  key: string) { return this.service.result(await this.auth.authenticate(h), key); }
  @Header('Cache-Control', 'no-store')
  @Get(':id')
  async detail(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) { return this.service.detail(await this.auth.authenticate(h), id); }
  @Header('Cache-Control', 'no-store')
  @Post(':id/recover')
  async recover(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) { return this.service.recover(await this.auth.authenticate(h), id); }
  @Header('Cache-Control', 'no-store')
  @Post(':id/cancel')
  async cancel(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) { return this.service.recover(await this.auth.authenticate(h), id, true); }
}
