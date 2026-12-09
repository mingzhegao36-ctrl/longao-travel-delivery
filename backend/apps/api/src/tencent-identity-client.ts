import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash, createHmac } from 'node:crypto';
import { type IdentityResult, validateIdentityNumber } from './identity-policy.js';

const host = 'faceid.tencentcloudapi.com';
const contentType = 'application/json; charset=utf-8';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const hmac = (key: string | Buffer, text: string) => createHmac('sha256', key).update(text).digest();

export function identityHeaders(body: string, secretId: string, secretKey: string, timestamp: number) {
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const signedHeaders = 'content-type;host;x-tc-action';
  const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-tc-action:idcardverification\n`;
  const canonical = ['POST', '/', '', canonicalHeaders, signedHeaders, sha256(body)].join('\n');
  const scope = `${date}/faceid/tc3_request`;
  const toSign = ['TC3-HMAC-SHA256', String(timestamp), scope, sha256(canonical)].join('\n');
  const signingKey = hmac(hmac(hmac(`TC3${secretKey}`, date), 'faceid'), 'tc3_request');
  const signature = createHmac('sha256', signingKey).update(toSign).digest('hex');
  return {
    'Content-Type': contentType,
    'X-TC-Action': 'IdCardVerification',
    'X-TC-Version': '2018-03-01',
    'X-TC-Timestamp': String(timestamp),
    Authorization: `TC3-HMAC-SHA256 Credential=${secretId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function parseIdentityResult(input: unknown): IdentityResult {
  const response = record(record(input).Response);
  const requestId = response.RequestId;
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) {
    return { state: 'UNKNOWN', errorCategory: 'INVALID_RESPONSE' };
  }
  const base = { providerRequestId: requestId };
  if (response.Error) {
    const code = record(response.Error).Code;
    if (code === 'UnauthorizedOperation.Arrears' && response.Result === undefined) {
      return { ...base, state: 'ARREARS', errorCategory: code };
    }
    const category = typeof code === 'string' ? code.split('.')[0] : '';
    const known = ['AuthFailure', 'UnauthorizedOperation', 'ResourceUnavailable', 'LimitExceeded', 'RequestLimitExceeded', 'InvalidParameter'];
    return { ...base, state: 'UNAVAILABLE', errorCategory: known.includes(category) ? category : 'PROVIDER_ERROR' };
  }
  switch (response.Result) {
    case '0': return { ...base, state: 'MATCHED' };
    case '-1': return { ...base, state: 'MISMATCH' };
    case '-2': case '-3': case '-5': return { ...base, state: 'INVALID' };
    case '-7': return { ...base, state: 'UNAVAILABLE', errorCategory: 'LimitExceeded' };
    case '-4': case '-6': return { ...base, state: 'UNAVAILABLE', errorCategory: 'PROVIDER_UNAVAILABLE' };
    default: return { ...base, state: 'UNKNOWN', errorCategory: 'INVALID_RESPONSE' };
  }
}

@Injectable()
export class TencentIdentityClient {
  assertConfigured() {
    if (process.env.IDENTITY_VERIFICATION_ENABLED !== 'true'
      || !process.env.IDENTITY_SECRET_ID?.trim() || !process.env.IDENTITY_SECRET_KEY?.trim()) {
      throw new ServiceUnavailableException('身份核验服务尚未启用，请稍后重试');
    }
  }

  async verify(name: string, number: string): Promise<IdentityResult> {
    this.assertConfigured();
    validateIdentityNumber(number);
    const body = JSON.stringify({ Name: name, IdCard: number });
    const headers: Record<string, string> = identityHeaders(body,
      process.env.IDENTITY_SECRET_ID!, process.env.IDENTITY_SECRET_KEY!, Math.floor(Date.now() / 1000));
    if (process.env.IDENTITY_SESSION_TOKEN) headers['X-TC-Token'] = process.env.IDENTITY_SESSION_TOKEN;
    try {
      const response = await fetch(`https://${host}`, {
        method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(8000),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return { state: 'UNKNOWN', errorCategory: 'HTTP_ERROR' };
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 65536) {
          await reader.cancel();
          return { state: 'UNKNOWN', errorCategory: 'RESPONSE_TOO_LARGE' };
        }
        chunks.push(part.value);
      }
      return parseIdentityResult(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown);
    } catch {
      // Never expose upstream exceptions, payloads, headers, or credentials.
      return { state: 'UNKNOWN', errorCategory: 'NETWORK_OR_PARSE' };
    }
  }
}
