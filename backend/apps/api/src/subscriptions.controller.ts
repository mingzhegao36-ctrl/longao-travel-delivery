import {Body,Controller,Get,Header,Headers,Inject,Post} from '@nestjs/common';
import {AuthService} from './auth.service.js';
import {SubscriptionsService} from './subscriptions.service.js';
@Controller('subscriptions')
export class SubscriptionsController{
 constructor(@Inject(AuthService) private readonly auth:AuthService,@Inject(SubscriptionsService) private readonly service:SubscriptionsService){}
 @Get('templates') @Header('Cache-Control','no-store') templates(){return this.service.catalog();}
 @Post('prepare') @Header('Cache-Control','no-store') async prepare(@Headers('authorization') h:string|undefined,@Body() body:unknown){
  return this.service.prepare(await this.auth.authenticate(h),body);
 }
 @Post('consent') @Header('Cache-Control','no-store') async consent(@Headers('authorization') h:string|undefined,@Body() body:unknown){return this.service.consent(await this.auth.authenticate(h),body);}
 @Get('history') @Header('Cache-Control','no-store') async history(@Headers('authorization') h?:string){return this.service.history(await this.auth.authenticate(h));}
}
