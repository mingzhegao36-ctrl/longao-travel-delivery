import { Body, Controller, Header, HttpCode, Post, Req, UseFilters } from '@nestjs/common';
import { AdminErrors, type AdminRequest } from './admin-http.js';
import { StaffConfirmCodeService } from './staff-confirm-code.service.js';

@Controller()
@UseFilters(AdminErrors)
export class StaffConfirmCodeController {
  constructor(private readonly codes: StaffConfirmCodeService) {}

  @Post('admin/staff-confirm-code')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  generate(@Req() req: AdminRequest, @Body() body: unknown) {
    return this.codes.staffConfirmCode(req, body);
  }
}
