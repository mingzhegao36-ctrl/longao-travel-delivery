import { Body, Controller, Get, Header, HttpCode, Param, Post, Req, Res, UseFilters } from '@nestjs/common';
import { AdminAuthService } from './admin-auth.service.js';
import { AdminErrors, config, cookieValue } from './admin-http.js';
import type { AdminRequest, AdminResponse } from './admin-http.js';

@Controller('admin-auth')
@UseFilters(AdminErrors)
export class AdminAuthController {
  constructor(private readonly auth: AdminAuthService) {}

  @Get('csrf')
  @Header('Cache-Control', 'no-store')
  csrf(@Req() req: AdminRequest, @Res({ passthrough: true }) res: AdminResponse) {
    return this.auth.csrf(req, res);
  }

  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  login(@Req() req: AdminRequest, @Res({ passthrough: true }) res: AdminResponse, @Body() body: unknown) {
    return this.auth.login(req, res, body);
  }

  @Get('me')
  @Header('Cache-Control', 'no-store')
  me(@Req() req: AdminRequest) { return this.auth.me(req); }

  @Post('logout')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  logout(@Req() req: AdminRequest, @Res({ passthrough: true }) res: AdminResponse) {
    return this.auth.logout(req, res);
  }

  @Post('reauth')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  reauth(@Req() req: AdminRequest, @Body() body: unknown) { return this.auth.provePassword(req, body); }

  @Post('change-password')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async password(@Req() req: AdminRequest, @Res({ passthrough: true }) res: AdminResponse, @Body() body: unknown) {
    const result = await this.auth.provePassword(req, body, true);
    res.setHeader('Set-Cookie', cookieValue(config().cookie, '', 0));
    return result;
  }

  @Get('sessions')
  @Header('Cache-Control', 'no-store')
  sessions(@Req() req: AdminRequest) { return this.auth.sessions(req); }

  @Post('sessions/:sessionId/revoke')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  revoke(@Req() req: AdminRequest, @Param('sessionId') id: string) { return this.auth.revoke(req, id); }

  @Post('sessions/revoke-others')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  others(@Req() req: AdminRequest) { return this.auth.revoke(req); }

  @Post('activity')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  activity(@Req() req: AdminRequest, @Body() body: unknown) { return this.auth.activity(req, body); }
}
