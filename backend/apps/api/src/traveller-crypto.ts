import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';

export function travellerKeyConfigured() { return /^[a-fA-F0-9]{64}$/.test(process.env.TRAVELLER_ENCRYPTION_KEY || ''); }
function key() {
  if (!travellerKeyConfigured()) throw new ServiceUnavailableException('乘客资料加密配置尚未就绪');
  return Buffer.from(process.env.TRAVELLER_ENCRYPTION_KEY!, 'hex');
}
export function sealTraveller(value: unknown, context: string) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return JSON.stringify({ format: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') });
}
export function openTraveller(value: string, context: string): unknown {
  try {
    const envelope = JSON.parse(value);
    if (envelope.format !== 1) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(envelope.iv, 'base64'));
    decipher.setAAD(Buffer.from(context)); decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64')), decipher.final()]).toString('utf8'));
  } catch { throw new ServiceUnavailableException('乘客资料暂时无法读取，请联系管理员'); }
}
export function travellerDocumentHash(appid: string, owner: string, type: string, number: string) {
  const hashKey = createHmac('sha256', key()).update('longao-traveller-document-index-v1').digest();
  return createHmac('sha256', hashKey).update(JSON.stringify([appid, owner, type, number])).digest('hex');
}
