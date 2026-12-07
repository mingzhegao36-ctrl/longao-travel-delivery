import { Body, Controller, Get, Headers, Inject, Param, Post } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { DispatchService } from './dispatch.service.js';

@Controller('dispatch')
export class DispatchController {
  constructor(@Inject(AuthService) private readonly auth:AuthService,@Inject(DispatchService) private readonly dispatch:DispatchService) {}
  @Get() async board(@Headers('authorization') h?:string) { return this.dispatch.board(await this.auth.authenticate(h)); }
  @Get('trips/:id') async detail(@Headers('authorization') h:string|undefined,@Param('id') id:string) {return this.dispatch.detail(await this.auth.authenticate(h),id);}
  @Post('resources/:kind') async createResource(@Headers('authorization') h:string|undefined,@Param('kind') kind:string,@Body() data:unknown) {return this.dispatch.saveResource(await this.auth.authenticate(h),kind,undefined,data);}
  @Post('resources/:kind/:id') async updateResource(@Headers('authorization') h:string|undefined,@Param('kind') kind:string,@Param('id') id:string,@Body() data:unknown) {return this.dispatch.saveResource(await this.auth.authenticate(h),kind,id,data);}
  @Post('trips/:id/config') async config(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() data:unknown) {return this.dispatch.configure(await this.auth.authenticate(h),id,data);}
  @Post('trips/:id/plan') async assign(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() data:unknown) {return this.dispatch.assign(await this.auth.authenticate(h),id,data);}
  @Post('trips/:id/reports') async report(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() data:unknown) {return this.dispatch.report(await this.auth.authenticate(h),id,data);}
}
