import { Body, Controller, Header, Inject, Post, Req, UseFilters } from '@nestjs/common';
import { AdminBusinessErrors } from './admin-business-errors.js';
import type { AdminRequest } from './admin-http.js';
import { CheckinRehearsalService } from './checkin-rehearsal.service.js';

@Controller('admin/checkin-rehearsals')
@UseFilters(AdminBusinessErrors)
export class CheckinRehearsalController {
  constructor(@Inject(CheckinRehearsalService) private readonly service: CheckinRehearsalService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  issue(@Req() req: AdminRequest, @Body() body: unknown) {
    return this.service.issue(req, body);
  }
}
