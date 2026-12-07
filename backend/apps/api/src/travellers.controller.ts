import { Body, Controller, ForbiddenException, Get, Header, Headers, Inject, Param, Post } from '@nestjs/common';
import { AuthService, demoEnabled } from './auth.service.js';
import { CloudTravellersService } from './cloud-travellers.service.js';
import { TravellersService } from './travellers.service.js';

@Controller('travellers')
export class TravellersController {
  constructor(@Inject(AuthService) private readonly auth: AuthService, @Inject(TravellersService) private readonly local: TravellersService, @Inject(CloudTravellersService) private readonly cloud: CloudTravellersService) {}
  private get travellers() { return demoEnabled() ? this.local : this.cloud; }

  private async owner(header?: string) {
    const principal = await this.auth.authenticate(header);
    if (principal.role !== 'USER' || !principal.identity.permissions.includes('own.profile')) {
      throw new ForbiddenException('请使用已授权的用户身份管理本人资料');
    }
    return principal.identity.id;
  }

  @Header('Cache-Control', 'no-store') @Get() async list(@Headers('authorization') header?: string) {
    return this.travellers.list(await this.owner(header));
  }

  @Header('Cache-Control', 'no-store') @Post() async create(@Headers('authorization') header: string | undefined, @Body() input: unknown) {
    return this.travellers.save(await this.owner(header), undefined, input);
  }

  @Header('Cache-Control', 'no-store')
  @Post(':id/remove')
  async remove(
    @Headers('authorization') header: string | undefined,
    @Param('id') id: string,
    @Body('version') version: unknown,
  ) {
    return this.travellers.remove(await this.owner(header), id, version);
  }

  @Header('Cache-Control', 'no-store') @Post(':id') async update(@Headers('authorization') header: string | undefined, @Param('id') id: string, @Body() input: unknown) {
    return this.travellers.save(await this.owner(header), id, input);
  }
}
