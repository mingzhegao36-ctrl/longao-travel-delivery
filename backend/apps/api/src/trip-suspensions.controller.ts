import {Body,Controller,Get,Header,Headers,Inject,Param,Post} from '@nestjs/common';
import {AuthService} from './auth.service.js';
import {TripSuspensionsService} from './trip-suspensions.service.js';
@Controller('suspensions')
export class TripSuspensionsController {
 constructor(@Inject(AuthService)private readonly auth:AuthService,@Inject(TripSuspensionsService)private readonly service:TripSuspensionsService){}
 @Get() @Header('Cache-Control','no-store') async board(@Headers('authorization') h?:string){return this.service.board(await this.auth.authenticate(h));}
 @Get('trips/:id/preview') @Header('Cache-Control','no-store') async preview(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.service.preview(await this.auth.authenticate(h),id);}
 @Post('trips/:id/confirm') @Header('Cache-Control','no-store') async confirm(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.confirm(await this.auth.authenticate(h),id,b);}
 @Post('trips/:id/incidents') @Header('Cache-Control','no-store') async incident(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.incident(await this.auth.authenticate(h),id,b);}
 @Post('orders/:id/recover') @Header('Cache-Control','no-store') async recover(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.service.recover(await this.auth.authenticate(h),id);}
 @Post('orders/:id/execute') @Header('Cache-Control','no-store') async execute(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.execute(await this.auth.authenticate(h),id,b);}
 @Post('orders/:id/simulate-refund') @Header('Cache-Control','no-store') async simulate(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.service.simulateSuccess(await this.auth.authenticate(h),id);}
 @Post('contacts/:id') @Header('Cache-Control','no-store') async contact(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.contactResult(await this.auth.authenticate(h),id,b);}
}
