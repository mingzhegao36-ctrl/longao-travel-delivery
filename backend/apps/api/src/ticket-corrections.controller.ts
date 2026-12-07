import {Body,Controller,Get,Header,Headers,Inject,Param,Post} from '@nestjs/common';
import {AuthService} from './auth.service.js';
import {TicketCorrectionsService} from './ticket-corrections.service.js';
@Controller('corrections')
export class TicketCorrectionsController {
 constructor(@Inject(AuthService) private readonly auth:AuthService,@Inject(TicketCorrectionsService) private readonly service:TicketCorrectionsService){}
 @Get() @Header('Cache-Control','no-store') async board(@Headers('authorization') h?:string){return this.service.board(await this.auth.authenticate(h));}
 @Get('orders/:id') @Header('Cache-Control','no-store') async selection(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.service.selection(await this.auth.authenticate(h),id);}
 @Post('orders/:id/quote') @Header('Cache-Control','no-store') async quote(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.quote(await this.auth.authenticate(h),id,b);}
 @Post('orders/:id/apply') @Header('Cache-Control','no-store') async apply(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.apply(await this.auth.authenticate(h),id,b);}
 @Get('requests/:key') @Header('Cache-Control','no-store') async result(@Headers('authorization') h:string|undefined,@Param('key') key:string){return this.service.result(await this.auth.authenticate(h),key);}
 @Get(':id') @Header('Cache-Control','no-store') async detail(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.service.detail(await this.auth.authenticate(h),id);}
 @Post(':id/review') @Header('Cache-Control','no-store') async review(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.review(await this.auth.authenticate(h),id,b);}
 @Post(':id/prepare-payment') @Header('Cache-Control','no-store') async prepare(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.service.preparePayment(await this.auth.authenticate(h),id);}
 @Post(':id/simulate-pay') @Header('Cache-Control','no-store') async pay(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.service.simulatePay(await this.auth.authenticate(h),id);}
 @Post(':id/recover') @Header('Cache-Control','no-store') async recover(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.service.recover(await this.auth.authenticate(h),id);}
 @Post(':id/simulate-refund') @Header('Cache-Control','no-store') async refund(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.service.simulateRefund(await this.auth.authenticate(h),id);}
}
