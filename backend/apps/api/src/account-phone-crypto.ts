import { ServiceUnavailableException } from '@nestjs/common';
import { openTraveller, sealTraveller, travellerKeyConfigured } from './traveller-crypto.js';

function phoneContext(appid: string, accountId: string) {
  return JSON.stringify(['account-phone-v1', appid, accountId]);
}

export function sealAccountPhone(phone: string, appid: string, accountId: string) {
  return sealTraveller(phone, phoneContext(appid, accountId));
}

export function openAccountPhone(encrypted: string, appid: string, accountId: string) {
  const phone = openTraveller(encrypted, phoneContext(appid, accountId));
  if (typeof phone !== 'string' || !/^1[3-9]\d{9}$/.test(phone)) throw new ServiceUnavailableException('绑定手机号暂不可用');
  return phone;
}

export function readableAccountPhone(encrypted: string | undefined, appid: string | undefined, accountId: string) {
  if (!encrypted || !appid || !travellerKeyConfigured()) return '';
  try {
    return openAccountPhone(encrypted, appid, accountId);
  } catch {
    // Legacy ciphertext or a mismatched key must not prevent listing the account.
    return '';
  }
}
