import { Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { CloudTicketNotificationsService, type NotificationRequest } from './cloud-ticket-notifications.service.js';

@Controller('payments/wechat')
export class CloudTicketNotificationsController {
  constructor(
    @Inject(CloudTicketNotificationsService) private readonly notifications: CloudTicketNotificationsService,
  ) {}

  @Post('notify')
  @HttpCode(204)
  async receive(@Req() request: NotificationRequest) {
    await this.notifications.receive(request);
  }
}
