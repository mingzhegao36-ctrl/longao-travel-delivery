import { Body, Controller, Get, Header, Headers, Inject, Post } from '@nestjs/common';
import { DatabaseService } from './database.service.js';
import { AuthService, demoEnabled } from './auth.service.js';
@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService, @Inject(DatabaseService) private readonly db: DatabaseService) {}
  @Header('Cache-Control', 'no-store') @Get('options') async options() { return { demo: demoEnabled(), wechatConfigured: !!process.env.WECHAT_APP_ID && !!process.env.WECHAT_APP_SECRET && await this.db.state() === 'connected' }; }
  @Header('Cache-Control', 'no-store') @Get('demo-accounts') accounts() { return this.auth.accounts(); }
  @Header('Cache-Control', 'no-store') @Post('demo-login') demoLogin(@Body() body: { accountId?: unknown }) { return this.auth.demoLogin(body?.accountId); }
  @Header('Cache-Control', 'no-store') @Post('wechat-login') wechat(@Body() body: { code?: unknown }) { return this.auth.wechatLogin(body?.code); }
  @Header('Cache-Control', 'no-store') @Get('me') async me(@Headers('authorization') header?: string) { return this.auth.profile(await this.auth.authenticate(header)); }
  @Header('Cache-Control', 'no-store')
  @Post('wechat-phone')
  async bindPhone(@Headers('authorization') header: string | undefined, @Body() body: unknown) {
    return this.auth.bindPhone(await this.auth.authenticate(header), body);
  }
  @Header('Cache-Control', 'no-store')
  @Get('bound-phone')
  async boundPhone(@Headers('authorization') header: string | undefined) {
    return this.auth.boundPhone(await this.auth.authenticate(header));
  }
  @Header('Cache-Control', 'no-store')
  @Post('profile')
  async saveProfile(@Headers('authorization') header: string | undefined, @Body() body: unknown) {
    await this.auth.saveProfile(await this.auth.authenticate(header), body);
    return this.auth.profile(await this.auth.authenticate(header));
  }
  @Header('Cache-Control', 'no-store') @Post('switch-role') async switchRole(@Headers('authorization') header: string | undefined, @Body() body: { role?: unknown }) { return this.auth.switchRole(await this.auth.authenticate(header), body?.role); }
  @Header('Cache-Control', 'no-store') @Post('logout') async logout(@Headers('authorization') header?: string) { return this.auth.logout(await this.auth.authenticate(header)); }
}
