import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { fail } from './admin-http.js';

let running = false;
const waiting: Array<() => void> = [];
export const passwordParameters = { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 };
export function password(value: unknown) {
  if (typeof value !== 'string' || value.length < 15 || value.length > 128
    || Buffer.byteLength(value, 'utf8') > 512) fail(400, 'INVALID_REQUEST');
  return value;
}
async function derive(value: string, salt: Buffer): Promise<Buffer> {
  if (running) {
    if (waiting.length >= 2) fail(503, 'AUTH_BUSY');
    await new Promise<void>(resolve => waiting.push(resolve));
  } else {
    running = true;
  }
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(value, salt, 32, passwordParameters, (error, key) => error ? reject(error) : resolve(key));
    });
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running = false;
  }
}
export async function hashPassword(value: string) {
  password(value);
  const salt = randomBytes(32);
  return { salt, hash: await derive(value, salt) };
}
export interface Credential {
  staff_id: string;
  username: string;
  password_hash: Buffer | null;
  salt: Buffer | null;
  algorithm: string;
  scrypt_n: number;
  scrypt_r: number;
  scrypt_p: number;
  credential_version: number;
}
export async function verifyPassword(value: string, credential?: Credential) {
  // Unknown, invited and corrupted credentials still pay the same derivation cost.
  const valid = credential?.algorithm === 'SCRYPT' && Number(credential.scrypt_n) === 65536
    && Number(credential.scrypt_r) === 8 && Number(credential.scrypt_p) === 2
    && Buffer.isBuffer(credential.salt) && credential.salt.length >= 16
    && Buffer.isBuffer(credential.password_hash) && credential.password_hash.length === 32;
  const actual = await derive(value, valid ? credential.salt! : Buffer.alloc(32));
  return timingSafeEqual(actual, valid ? credential.password_hash! : Buffer.alloc(32)) && Boolean(valid);
}
