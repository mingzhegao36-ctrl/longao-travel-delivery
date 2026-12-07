import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from './database.service.js';

@Controller('health')
export class HealthController {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  @Get('live')
  live() {
    return { status: 'ok', service: 'longao-api', stage: 'scaffold' };
  }

  @Get('ready')
  async ready() {
    const database = await this.database.state();
    const result = {
      status: database === 'connected' ? 'ready' : 'not_ready',
      dependencies: { database },
    };
    if (database !== 'connected') throw new ServiceUnavailableException(result);
    return result;
  }
}
