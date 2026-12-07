import {BadRequestException,Body,Controller,Get,Header,Headers,Inject,Param,Post} from '@nestjs/common';
import {AuthService} from './auth.service.js';
import {FinanceService} from './finance.service.js';
@Controller('finance')
export class FinanceController {
  constructor(@Inject(AuthService)private readonly auth:AuthService,@Inject(FinanceService)private readonly service:FinanceService){}
  @Get()
  @Header('Cache-Control', 'no-store')
  async board(@Headers('authorization') h?: string) {
    const board = this.service.board(await this.auth.authenticate(h));
    return {
      ...board,
      sources: board.sources.filter(item => item.business === 'BUS'),
      rules: board.rules.filter(rule => rule.business === 'BUS'),
    };
  }
  @Post('imports') @Header('Cache-Control','no-store') async importStatement(@Headers('authorization') h:string|undefined,@Body() b:unknown){return this.service.importStatement(await this.auth.authenticate(h),b);}
  @Post('imports/:id/action') @Header('Cache-Control','no-store') async reviewImport(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.reviewImport(await this.auth.authenticate(h),id,b);}
  @Post('rules')
  @Header('Cache-Control', 'no-store')
  async rule(@Headers('authorization') h: string | undefined, @Body() body: unknown) {
    const actor = await this.auth.authenticate(h);
    if (!body || typeof body !== 'object' || !('business' in body) || body.business !== 'BUS') {
      throw new BadRequestException('仅可设置直通车结算规则');
    }
    return this.service.saveRule(actor, body);
  }
  @Post('statements')
  @Header('Cache-Control', 'no-store')
  async create(@Headers('authorization') h: string | undefined, @Body() body: unknown) {
    const actor = await this.auth.authenticate(h);
    if (body && typeof body === 'object' && 'sourceIds' in body && Array.isArray(body.sourceIds)
      && body.sourceIds.some(id => typeof id === 'string' && id.startsWith('COMMERCE:'))) {
      throw new BadRequestException('新账单仅支持直通车订单');
    }
    return this.service.create(actor, body);
  }
  @Post('statements/:id/action') @Header('Cache-Control','no-store') async action(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.action(await this.auth.authenticate(h),id,b);}
  @Post('statements/:id/adjustments') @Header('Cache-Control','no-store') async adjustment(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.service.adjustment(await this.auth.authenticate(h),id,b);}
}
