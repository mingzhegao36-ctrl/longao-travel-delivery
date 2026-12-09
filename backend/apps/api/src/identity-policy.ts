import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { travellerKeyConfigured } from './traveller-crypto.js';
import type { Traveller } from './travellers.service.js';

export type IdentityState = 'PENDING' | 'UNKNOWN' | 'MATCHED' | 'MISMATCH' | 'INVALID' | 'UNAVAILABLE' | 'ARREARS';
export interface IdentityResult {
  state: IdentityState;
  providerRequestId?: string;
  errorCategory?: string;
}

export function validateIdentityNumber(number: string) {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  if (!/^\d{17}[\dX]$/.test(number)) {
    throw new BadRequestException('居民身份证须为18位，末位可为X');
  }
  const date = `${number.slice(6, 10)}-${number.slice(10, 12)}-${number.slice(12, 14)}`;
  const parsed = Date.parse(date);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== date
    || date > new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)) {
    throw new BadRequestException('身份证出生日期无效');
  }
  const sum = weights.reduce((total, weight, index) => total + Number(number[index]) * weight, 0);
  if ('10X98765432'[sum % 11] !== number[17]) {
    throw new BadRequestException('身份证校验码不正确，请核对号码');
  }
}

export function identityHash(appid: string, owner: string, person: Traveller) {
  if (!travellerKeyConfigured()) throw new ServiceUnavailableException('乘客资料加密配置尚未就绪');
  const key = createHmac('sha256', Buffer.from(process.env.TRAVELLER_ENCRYPTION_KEY!, 'hex'))
    .update('longao-identity-verification-v1').digest();
  return createHmac('sha256', key)
    .update(JSON.stringify([appid, owner, person.documentType, person.name, person.documentNumber, person.birthDate]))
    .digest('hex');
}

function integer(name: string, fallback: number, max: number) {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new ServiceUnavailableException('身份核验限额配置无效');
  }
  return value;
}

export function identityLimits() {
  // Provisional test defaults; deployment must review the documented limits.
  return {
    ownerDaily: integer('IDENTITY_OWNER_DAILY_LIMIT', 3, 100),
    appDaily: integer('IDENTITY_APP_DAILY_LIMIT', 100, 100000),
    cooldownMs: integer('IDENTITY_COOLDOWN_SECONDS', 60, 86400) * 1000,
    cacheMs: integer('IDENTITY_CACHE_DAYS', 30, 365) * 86400000,
  };
}

export function identityDay(now: number) {
  return new Date(now + 8 * 3600000).toISOString().slice(0, 10);
}
