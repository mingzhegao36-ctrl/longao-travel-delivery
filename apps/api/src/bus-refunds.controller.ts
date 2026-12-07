import { Body, Controller, Get, Header, Headers, Inject, Param, Post, Query } from '@nestjs/common';
import { AuthService, demoEnabled } from './auth.service.js';
import { BusRefundsService } from './bus-refunds.service.js';
import { CloudBusRefundsService } from './cloud-bus-refunds.service.js';
@Controller('refunds')
export class BusRefundsController {
  constructor(
  @Inject(AuthService)
  private readonly auth: AuthService, 
  @Inject(BusRefundsService)
  private readonly local: BusRefundsService, 
  @Inject(CloudBusRefundsService)
  private readonly cloud: CloudBusRefundsService) { }
  private get service() { return demoEnabled() ? this.local : this.cloud; }
  @Get()
  @Header('Cache-Control', 'no-store')
  async board(
  @Headers('authorization')
  h?: string) { return this.service.board(await this.auth.authenticate(h)); }
  @Get('orders/:orderId')
  @Header('Cache-Control', 'no-store')
  async selection(
  @Headers('authorization')
  h: string | undefined, 
  @Param('orderId')
  id: string, @Query('cursor') cursor?: string) {
    return this.service.selection(await this.auth.authenticate(h), id, cursor);
  }
  @Post('orders/:orderId/quote')
  @Header('Cache-Control', 'no-store')
  async quote(
  @Headers('authorization')
  h: string | undefined, 
  @Param('orderId')
  id: string, 
  @Body()
  body: unknown) { return this.service.quote(await this.auth.authenticate(h), id, body); }
  @Post('orders/:orderId/apply')
  @Header('Cache-Control', 'no-store')
  async apply(
  @Headers('authorization')
  h: string | undefined, 
  @Param('orderId')
  id: string, 
  @Body()
  body: unknown) {
    const principal = await this.auth.authenticate(h);
    if (!demoEnabled()) return this.cloud.apply(principal, id, body);
    const refund = this.local.apply(principal, id, body);
    if (refund.state === 'PROCESSING') return (await this.local.recover(principal, refund.id)).refund;
    return refund;
  }
  @Get('requests/:key')
  @Header('Cache-Control', 'no-store')
  async result(
  @Headers('authorization')
  h: string | undefined, 
  @Param('key')
  key: string) { return this.service.result(await this.auth.authenticate(h), key); }
  @Get('withdrawals/:key')
  @Header('Cache-Control', 'no-store')
  async withdrawalResult(
  @Headers('authorization')
  h: string | undefined, 
  @Param('key')
  key: string, @Query('refundId') refundId?: string) {
    return this.service.withdrawalResult(await this.auth.authenticate(h), key, refundId);
  }
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async detail(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) { return this.service.detail(await this.auth.authenticate(h), id); }
  @Post(':id/review')
  @Header('Cache-Control', 'no-store')
  async review(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string, 
  @Body()
  body: unknown) { return this.service.review(await this.auth.authenticate(h), id, body); }
  @Post(':id/withdraw')
  @Header('Cache-Control', 'no-store')
  async withdraw(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string, 
  @Body()
  body: unknown) { return this.service.withdraw(await this.auth.authenticate(h), id, body); }
  @Post(':id/withdraw-tickets')
  @Header('Cache-Control', 'no-store')
  async withdrawTickets(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string, 
  @Body()
  body: unknown) { return this.service.withdrawTickets(await this.auth.authenticate(h), id, body); }
  @Post(':id/execute')
  @Header('Cache-Control', 'no-store')
  async execute(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string, 
  @Body()
  body: unknown) { return this.service.execute(await this.auth.authenticate(h), id, body); }
  @Post(':id/recover')
  @Header('Cache-Control', 'no-store')
  async recover(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) { return this.service.recover(await this.auth.authenticate(h), id); }
  @Post(':id/simulate-success')
  @Header('Cache-Control', 'no-store')
  async simulate(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) { return this.service.simulateSuccess(await this.auth.authenticate(h), id); }
}
