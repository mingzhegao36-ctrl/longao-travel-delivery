import { Controller, Get, Header, Headers, Inject, Param } from '@nestjs/common';
import { AuthService, demoEnabled } from './auth.service.js';
import { CloudBusTicketsService } from './cloud-bus-tickets.service.js';
import { BusTicketsService } from './bus-tickets.service.js';
@Controller()
export class BusTicketsController {
  constructor(
  @Inject(AuthService)
  private readonly auth: AuthService, 
  @Inject(BusTicketsService)
  private readonly tickets: BusTicketsService, 
  @Inject(CloudBusTicketsService)
  private readonly cloud: CloudBusTicketsService) { }
  @Get('orders/bus/:id/tickets')
  @Header('Cache-Control', 'no-store')
  async own(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) {
    const p = await this.auth.authenticate(h);
    return demoEnabled() ? this.tickets.own(p, id) : this.cloud.own(p, id);
  }
  @Get('dispatch/trips/:id/manifest')
  @Header('Cache-Control', 'no-store')
  async manifest(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) { return this.tickets.manifest(await this.auth.authenticate(h), id); }
}
