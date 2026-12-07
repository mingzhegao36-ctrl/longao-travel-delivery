import { Body, Controller, ForbiddenException, Header, Headers, Inject, Param, Post } from '@nestjs/common';
import { AuthService, demoEnabled } from './auth.service.js';
import { BusPaymentsService } from './bus-payments.service.js';
import { CloudBusOrdersService } from './cloud-bus-orders.service.js';
import { CloudBusPaymentsService } from './cloud-bus-payments.service.js';
@Controller('orders/bus')
export class BusPaymentsController {
  constructor(
  @Inject(AuthService)
  private readonly auth: AuthService, 
  @Inject(BusPaymentsService)
  private readonly payments: BusPaymentsService, 
  @Inject(CloudBusOrdersService)
  private readonly cloud: CloudBusOrdersService, 
  @Inject(CloudBusPaymentsService)
  private readonly money: CloudBusPaymentsService) { }
  private async owner(header?: string) { const p = await this.auth.authenticate(header); if (p.role !== 'USER' || !p.identity.roles.includes('USER') || !p.identity.permissions.includes('own.orders'))
    throw new ForbiddenException('请使用用户身份操作本人订单'); return p.identity.id; }
  private async user(header?: string) {
    const p = await this.auth.authenticate(header);
    if (!demoEnabled() || !p.demo || p.role !== 'USER' || !p.identity.roles.includes('USER') || !p.identity.permissions.includes('own.orders'))
      throw new ForbiddenException('当前支付流程仅供本地演示用户操作本人订单');
    return p.identity.id;
  }
  @Header('Cache-Control', 'no-store')
  @Post(':id/payment')
  async prepare(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) {
    if (demoEnabled())
      return this.payments.prepare(await this.user(h), id);
    if (!this.money.store.enabled())
      throw new ForbiddenException('云端付款未开放');
    return this.money.prepare(await this.auth.authenticate(h), id);
  }
  @Header('Cache-Control', 'no-store')
  @Post(':id/cancel')
  async cancel(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) {
    if (demoEnabled())
      return this.payments.cancel(await this.user(h), id);
    const owner = await this.owner(h);
    return this.money.store.enabled() ? this.money.recover(owner, id, true) : this.cloud.recover(owner, id, true);
  }
  @Header('Cache-Control', 'no-store')
  @Post(':id/recover')
  async recover(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) {
    if (demoEnabled())
      return this.payments.recover(await this.user(h), id);
    const owner = await this.owner(h);
    return this.money.store.enabled() ? this.money.recover(owner, id) : this.cloud.recover(owner, id);
  }
  @Post(':id/simulate-pay')
  async simulate(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) { return this.payments.simulatePay(await this.user(h), id); }
  @Post('local-payment/callback')
  async callback(
  @Body()
  input: unknown) {
    if (!demoEnabled())
      throw new ForbiddenException('本地支付通知未开放');
    return this.payments.callback(input);
  }
}
