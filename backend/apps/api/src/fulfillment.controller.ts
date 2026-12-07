import {Body,Controller,Get,Header,Headers,Inject,Param,Post} from '@nestjs/common';
import {AuthService} from './auth.service.js';
import {FulfillmentService} from './fulfillment.service.js';
@Controller('fulfillment')
export class FulfillmentController {
 constructor(@Inject(AuthService)private readonly auth:AuthService,@Inject(FulfillmentService)private readonly service:FulfillmentService){}
 @Get() @Header('Cache-Control','no-store') async board(@Headers('authorization') h?:string){return this.service.board(await this.auth.authenticate(h));}
 @Post(':id/action') @Header('Cache-Control','no-store') async action(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.action(await this.auth.authenticate(h),id,b);}
}
