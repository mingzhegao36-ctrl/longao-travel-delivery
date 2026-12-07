import { Body, Controller, ForbiddenException, Get, Header, Headers, Inject, Param, Post } from '@nestjs/common';
import { AuthService, demoEnabled } from './auth.service.js';
import { IdentityVerificationService } from './identity-verification.service.js';

@Controller('identity-verifications')
export class IdentityVerificationController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(IdentityVerificationService) private readonly service: IdentityVerificationService,
  ) {}

  private async owner(header?: string) {
    const principal = await this.auth.authenticate(header);
    if (demoEnabled() || principal.role !== 'USER' || !principal.identity.permissions.includes('own.profile')) {
      throw new ForbiddenException('请使用云端用户身份核验乘客资料');
    }
    return principal.identity.id;
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Headers('authorization') header?: string) {
    return this.service.list(await this.owner(header));
  }

  @Post(':id')
  @Header('Cache-Control', 'no-store')
  async verify(@Headers('authorization') header: string | undefined, @Param('id') id: string, @Body() input: unknown) {
    return this.service.verify(await this.owner(header), id, input);
  }
}
