import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

@Catch()
export class AdminBusinessErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse();
    const status = error instanceof HttpException ? error.getStatus() : 503;
    const body = error instanceof HttpException ? error.getResponse() : null;
    const record = body && typeof body === 'object' ? body as Record<string, unknown> : {};
    const code = typeof record.code === 'string' ? record.code
      : status === 401 ? 'SESSION_EXPIRED' : status === 403 ? 'PERMISSION_DENIED' : 'BUSINESS_REJECTED';
    // Only known validation/conflict messages cross this boundary; SQL/provider
    // failures use a generic message and never expose infrastructure details.
    const message = [400, 409, 422].includes(status) && typeof record.message === 'string'
      ? record.message : '操作未完成，请刷新记录核对；结果未知时仅查询原记录。';
    response.setHeader('Cache-Control', 'no-store');
    response.status(status).json({ code, message, requestId: randomUUID() });
  }
}
