import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { staffEnvironment } from './staff-permissions.js';

export interface AdminRequest {
  headers: Record<string, string | string[] | undefined>;
  socket: { remoteAddress?: string };
}
export interface AdminResponse {
  setHeader(name: string, value: string | string[]): void;
}
export function fail(status: number, code: string): never {
  throw new HttpException({ code, message: code, requestId: randomUUID() }, status);
}
@Catch()
export class AdminErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse();
    const status = error instanceof HttpException ? error.getStatus() : 503;
    const body = error instanceof HttpException ? error.getResponse() : null;
    const code = body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
      ? body.code : status === 401 ? 'SESSION_EXPIRED' : status === 403 ? 'PERMISSION_DENIED'
        : status === 409 ? 'VERSION_CONFLICT' : status === 400 ? 'INVALID_REQUEST' : 'DEPENDENCY_UNAVAILABLE';
    response.setHeader('Cache-Control', 'no-store');
    if (status === 429) response.setHeader('Retry-After', '60');
    const messages: Record<string, string> = {
      WXACODE_CONFIG_INVALID: '小程序码配置未就绪，请检查微信应用凭据及版本配置。',
      WXACODE_UPSTREAM_FAILED: '微信小程序码生成失败，请稍后重试或联系管理员检查微信配置。',
    };
    response.status(status).json({ code, message: messages[code] || code, requestId: randomUUID() });
  }
}
export function config() {
  if (process.env.ADMIN_AUTH_ENABLED !== 'true') fail(503, 'DEPENDENCY_UNAVAILABLE');
  const appid = process.env.WECHAT_APP_ID || '';
  const environment = staffEnvironment(appid);
  const secret = process.env.ADMIN_AUTH_SECRET || '';
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(secret)) fail(503, 'DEPENDENCY_UNAVAILABLE');
  const local = process.env.ADMIN_AUTH_LOCAL_HTTP === 'true';
  if (local && (process.env.NODE_ENV !== 'development' || process.env.HOST !== '127.0.0.1'
    || process.env.DB_HOST !== '127.0.0.1' || process.env.DATABASE_URL
    || environment !== 'local-admin')) fail(503, 'DEPENDENCY_UNAVAILABLE');
  const origins = (process.env.ADMIN_AUTH_ORIGINS || '').split(',').filter(Boolean);
  if (!origins.length) fail(503, 'DEPENDENCY_UNAVAILABLE');
  for (const origin of origins) {
    let url: URL;
    try { url = new URL(origin); } catch { fail(503, 'DEPENDENCY_UNAVAILABLE'); }
    if (url.origin !== origin || (local
      ? url.protocol !== 'http:' || url.hostname !== '127.0.0.1'
      : url.protocol !== 'https:')) fail(503, 'DEPENDENCY_UNAVAILABLE');
  }
  return { appid, environment, secret, local, origins,
    cookie: local ? 'longao_admin_local' : '__Host-longao_admin',
    challenge: local ? 'longao_admin_csrf_local' : '__Host-longao_admin_csrf' };
}
export const sha = (value: string) => createHash('sha256').update(value).digest('hex');
export const randomToken = () => randomBytes(32).toString('base64url');
export const signed = (value: string) => createHmac('sha256', config().secret).update(value).digest('base64url');
export function equal(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function header(req: AdminRequest, name: string) {
  const value = req.headers[name];
  return typeof value === 'string' ? value : '';
}
export function cookie(req: AdminRequest, name: string) {
  const values = header(req, 'cookie').split(';').map(value => value.trim())
    .filter(value => value.startsWith(name + '='));
  return values.length === 1 ? values[0].slice(name.length + 1) : '';
}
export function cookieValue(name: string, value: string, seconds: number) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}`
    + (config().local ? '' : '; Secure');
}
export function origin(req: AdminRequest) {
  const value = header(req, 'origin');
  if (!value) fail(400, 'ORIGIN_REQUIRED');
  if (!config().origins.includes(value)) fail(403, 'CSRF_INVALID');
  if (config().local && !['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '')) {
    fail(403, 'PERMISSION_DENIED');
  }
}
export function object(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'INVALID_REQUEST');
  const result = value as Record<string, unknown>;
  if (required.some(key => !Object.hasOwn(result, key))
    || Object.keys(result).some(key => ![...required, ...optional].includes(key))) fail(400, 'INVALID_REQUEST');
  return result;
}
export function text(value: unknown, min = 1, max = 300) {
  if (typeof value !== 'string' || value.trim().length < min || value.length > max) fail(400, 'INVALID_REQUEST');
  return value.trim();
}
export function version(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) fail(400, 'INVALID_REQUEST');
  return value;
}
export function uuid(value: unknown) {
  const id = text(value, 36, 36);
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) fail(400, 'INVALID_REQUEST');
  return id;
}
