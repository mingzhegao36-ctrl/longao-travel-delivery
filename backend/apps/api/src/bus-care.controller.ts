import { Body, Controller, Get, Header, Headers, Inject, Param, Post } from '@nestjs/common';
import { CloudBusCareService } from './cloud-bus-care.service.js';
import { AuthService, demoEnabled } from './auth.service.js';
import { BusCareService } from './bus-care.service.js';
@Controller('bus-care')
export class BusCareController {
  constructor(
  @Inject(AuthService)
  private readonly auth: AuthService, 
  @Inject(BusCareService)
  private readonly local: BusCareService, 
  @Inject(CloudBusCareService)
  private readonly cloud: CloudBusCareService) { }
  private get service() { return demoEnabled() ? this.local : this.cloud; }
  @Header('Cache-Control', 'no-store')
  @Post('incidents')
  async incident(
  @Headers('authorization')
  h: string | undefined, 
  @Body()
  b: unknown) { return this.cloud.incident(await this.auth.authenticate(h), b); }
  @Header('Cache-Control', 'no-store')
  @Get()
  async board(
  @Headers('authorization')
  h: string | undefined) { return this.service.board(await this.auth.authenticate(h)); }
  @Header('Cache-Control', 'no-store')
  @Post()
  async propose(
  @Headers('authorization')
  h: string | undefined, 
  @Body()
  b: unknown) { return this.service.propose(await this.auth.authenticate(h), b); }
  @Header('Cache-Control', 'no-store')
  @Get(':id')
  async detail(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) { return this.service.detail(await this.auth.authenticate(h), id); }
  @Header('Cache-Control', 'no-store')
  @Post(':id/decide')
  async decide(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string, 
  @Body()
  b: unknown) { return this.service.decide(await this.auth.authenticate(h), id, b); }
  @Header('Cache-Control', 'no-store')
  @Post(':id/execute')
  async execute(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string, 
  @Body()
  b: unknown) { return this.service.execute(await this.auth.authenticate(h), id, b); }
  @Header('Cache-Control', 'no-store')
  @Post(':id/recover')
  async recover(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) { return this.service.recover(await this.auth.authenticate(h), id); }
  @Header('Cache-Control', 'no-store')
  @Post(':id/simulate-success')
  async simulate(
  @Headers('authorization')
  h: string | undefined, 
  @Param('id')
  id: string) { return this.local.simulateSuccess(await this.auth.authenticate(h), id); }
}
