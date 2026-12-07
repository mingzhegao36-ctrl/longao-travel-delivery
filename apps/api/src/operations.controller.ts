import { CloudContentService } from './cloud-content.service.js';
import { demoEnabled } from './auth.service.js';
import {Body,Controller,Get,Header,Headers,Inject,Param,Post} from '@nestjs/common';
import {AuthService} from './auth.service.js';
import {OperationsService} from './operations.service.js';
@Controller('operations')
export class OperationsController {
  constructor(@Inject(AuthService)private readonly auth:AuthService,@Inject(OperationsService)private readonly service:OperationsService, private readonly contentService:CloudContentService){}
  @Get()
  @Header('Cache-Control', 'no-store')
  async board(@Headers('authorization') h?: string) {
    const board = this.service.board(await this.auth.authenticate(h));
    if (!board.metrics) return board;
    const { busOrders, localBusCollectedFen, localBusRefundedFen, localBusNetFen, openSupport, businesses } = board.metrics;
    return {
      ...board,
      metrics: {
        busOrders, localBusCollectedFen, localBusRefundedFen, localBusNetFen, openSupport,
        businesses: businesses.filter(item => item.business === 'BUS'),
        scope: '本地直通车示例流水，含取消及未付款订单。实收与退款以已保存凭证汇总。',
      },
    };
  }
  @Get('content') @Header('Cache-Control','no-store') content(){return demoEnabled() ? this.service.publicContent() : this.contentService.list();}
  @Get('requests/:key') @Header('Cache-Control','no-store') async result(@Headers('authorization') h:string|undefined,@Param('key') key:string){return this.service.requestResult(await this.auth.authenticate(h),key);}
  @Post('merchants/apply') @Header('Cache-Control','no-store') async apply(@Headers('authorization') h:string|undefined,@Body() b:unknown){return this.service.applyMerchant(await this.auth.authenticate(h),b);}
  @Post('merchants/:id/review') @Header('Cache-Control','no-store') async review(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.reviewMerchant(await this.auth.authenticate(h),id,b);}
  @Post('resources') @Header('Cache-Control','no-store') async resource(@Headers('authorization') h:string|undefined,@Body() b:unknown){return this.service.saveResource(await this.auth.authenticate(h),b);}
  @Post('support') @Header('Cache-Control','no-store') async support(@Headers('authorization') h:string|undefined,@Body() b:unknown){return this.service.openSupport(await this.auth.authenticate(h),b);}
  @Post('support/:id/contact') @Header('Cache-Control','no-store') async contact(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.contactSupport(await this.auth.authenticate(h),id,b);}
  @Post('support/:id/reply') @Header('Cache-Control','no-store') async reply(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.replySupport(await this.auth.authenticate(h),id,b);}
  @Post('messages/:id/read') @Header('Cache-Control','no-store') async read(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.service.readMessage(await this.auth.authenticate(h),id);}
  @Post('coupons') @Header('Cache-Control','no-store') async coupon(@Headers('authorization') h:string|undefined,@Body() b:unknown){return this.service.createCoupon(await this.auth.authenticate(h),b);}
  @Post('coupons/:id/claim') @Header('Cache-Control','no-store') async claim(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.service.claimCoupon(await this.auth.authenticate(h),id);}
  @Post('content') @Header('Cache-Control','no-store') async contentSave(@Headers('authorization') h:string|undefined,@Body() b:unknown){return this.service.saveContent(await this.auth.authenticate(h),b);}
}
