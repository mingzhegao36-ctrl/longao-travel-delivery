import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { validateIdentityNumber, identityHash, identityDay, identityLimits } from '../apps/api/dist/identity-policy.js';
import { identityHeaders, parseIdentityResult, TencentIdentityClient } from '../apps/api/dist/tencent-identity-client.js';
import { bookingEvidence } from '../apps/api/dist/identity-arrears.js';
import { publicIdentity, requireVerifiedPassengers } from '../apps/api/dist/identity-verification-store.js';

// Deliberately fictional area code; never submitted to a live provider.
function number(first = '00000019900101001') {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  return first + '10X98765432'[weights.reduce((sum, w, i) => sum + w * Number(first[i]), 0) % 11];
}

test('identity checks reject incorrect checksums and invalid dates without exposing input', () => {
  validateIdentityNumber(number());
  assert.throws(() => validateIdentityNumber(number().slice(0, 17) + 'Z'), /18位/);
  const invalid = number().slice(0, 17) + (number().endsWith('0') ? '1' : '0');
  assert.throws(() => validateIdentityNumber(invalid), /校验码/);
  assert.throws(() => validateIdentityNumber(number('00000019900230001')), /出生日期/);
});

test('only an explicit string success result with request ID is trusted', () => {
  const response = Result => ({ Response: { Result, RequestId: 'fixture-request', Description: 'untrusted detail' } });
  assert.equal(parseIdentityResult(response('0')).state, 'MATCHED');
  assert.equal(parseIdentityResult(response('-1')).state, 'MISMATCH');
  for (const code of ['-2', '-3', '-5']) assert.equal(parseIdentityResult(response(code)).state, 'INVALID');
  for (const code of ['-4', '-6', '-7']) assert.equal(parseIdentityResult(response(code)).state, 'UNAVAILABLE');
  for (const value of [0, undefined, null, 'unknown']) assert.equal(parseIdentityResult(response(value)).state, 'UNKNOWN');
  assert.equal(parseIdentityResult({ Response: { Result: '0' } }).state, 'UNKNOWN');
  const error = parseIdentityResult({ Response: { RequestId: 'test', Error: { Code: 'AuthFailure.SecretIdNotFound' } } });
  assert.equal(error.errorCategory, 'AuthFailure');
  assert.ok(!JSON.stringify(error).includes('SecretIdNotFound'));
});

test('signed request binds payload, date, action and only the faceid endpoint', () => {
  const a = identityHeaders('{"Name":"fixture"}', 'fixture-id', 'fixture-key', 1551113065);
  assert.equal(a['X-TC-Action'], 'IdCardVerification');
  assert.equal(a['X-TC-Version'], '2018-03-01');
  assert.match(a.Authorization, /2019-02-25\/faceid\/tc3_request/);
  assert.match(a.Authorization, /SignedHeaders=content-type;host;x-tc-action, Signature=[a-f0-9]{64}$/);
  assert.notEqual(a.Authorization, identityHeaders('{}', 'fixture-id', 'fixture-key', 1551113065).Authorization);
  assert.ok(!JSON.stringify(a).includes('fixture-key'));
});

test('identity hash binds account, application and exact identity, without plaintext storage', () => {
  const previous = process.env.TRAVELLER_ENCRYPTION_KEY;
  process.env.TRAVELLER_ENCRYPTION_KEY = randomBytes(32).toString('hex');
  try {
    const person = { name: '虚构', documentType: 'CN_ID', documentNumber: number(), birthDate: '1990-01-01' };
    const hash = identityHash('app', 'owner', person);
    assert.match(hash, /^[a-f0-9]{64}$/);
    assert.notEqual(hash, identityHash('app', 'other', person));
    assert.notEqual(hash, identityHash('other-app', 'owner', person));
    assert.notEqual(hash, identityHash('app', 'owner', { ...person, name: '更名' }));
    assert.equal(hash, identityHash('app', 'owner', { ...person, version: 2 }));
  } finally {
    if (previous === undefined) delete process.env.TRAVELLER_ENCRYPTION_KEY;
    else process.env.TRAVELLER_ENCRYPTION_KEY = previous;
  }
});

test('stale attempts are unknown, expired matches cannot authorize, new bookings require a resident ID', async () => {
  assert.equal(publicIdentity({ state: 'PENDING', started_ms: 1 }, 30001).state, 'UNKNOWN');
  assert.equal(publicIdentity({ state: 'MATCHED', expires_ms: 10 }, 10).state, 'EXPIRED');
  assert.equal(publicIdentity().state, 'UNVERIFIED');
  await assert.rejects(requireVerifiedPassengers({ query() { throw new Error('must not query'); } },
    'app', 'owner', [{ name: '合成旅客', documentType: 'PASSPORT' }]), /居民身份证/);
  assert.equal(identityDay(Date.parse('2026-11-23T15:59:59Z')), '2026-11-23');
  assert.equal(identityDay(Date.parse('2026-11-23T16:00:00Z')), '2026-11-24');
});

test('invalid budget settings fail closed', () => {
  const old = process.env.IDENTITY_OWNER_DAILY_LIMIT;
  try {
    for (const value of ['0', '-1', 'NaN', '1.5', '101', '']) {
      process.env.IDENTITY_OWNER_DAILY_LIMIT = value;
      assert.throws(identityLimits, /配置无效/);
    }
  } finally {
    if (old === undefined) delete process.env.IDENTITY_OWNER_DAILY_LIMIT;
    else process.env.IDENTITY_OWNER_DAILY_LIMIT = old;
  }
});

test('provider is opt-in, never retries, bounds responses and masks network errors', async () => {
  const old = Object.fromEntries(['IDENTITY_VERIFICATION_ENABLED', 'IDENTITY_SECRET_ID', 'IDENTITY_SECRET_KEY']
    .map(key => [key, process.env[key]]));
  const original = global.fetch;
  const client = new TencentIdentityClient();
  let calls = 0;
  try {
    delete process.env.IDENTITY_VERIFICATION_ENABLED;
    global.fetch = async () => { calls++; throw new Error('private upstream text'); };
    await assert.rejects(client.verify('虚构', number()), /尚未启用/);
    assert.equal(calls, 0);
    Object.assign(process.env, { IDENTITY_VERIFICATION_ENABLED: 'true', IDENTITY_SECRET_ID: 'test', IDENTITY_SECRET_KEY: 'test' });
    assert.deepEqual(await client.verify('虚构', number()), { state: 'UNKNOWN', errorCategory: 'NETWORK_OR_PARSE' });
    assert.equal(calls, 1);
    global.fetch = async (url, options) => {
      calls++;
      assert.equal(url, 'https://faceid.tencentcloudapi.com');
      assert.equal(options.redirect, 'error');
      assert.ok(options.signal instanceof AbortSignal);
      return new Response('x'.repeat(70000));
    };
    assert.equal((await client.verify('虚构', number())).errorCategory, 'RESPONSE_TOO_LARGE');
    assert.equal(calls, 2);
  } finally {
    global.fetch = original;
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('只有明确欠费且带请求标识的响应可进入降级', () => {
  const Error = { Code: 'UnauthorizedOperation.Arrears' };
  const parse = Response => parseIdentityResult({ Response }).state;
  assert.equal(parse({ RequestId: 'example-request', Error }), 'ARREARS');
  for (const response of [
    { Error }, { RequestId: 'example-request', Error, Result: '-1' },
    { RequestId: 'example-request', Error: { Code: 'UnauthorizedOperation.ChargeStatusException' } },
    { RequestId: 'example-request', Error: { Code: 'RequestLimitExceeded.Global' } },
  ]) assert.notEqual(parse(response), 'ARREARS');
});

test('待查资格绑定购票请求、开关和证据时效', async t => {
  const settings = {
    IDENTITY_ARREARS_BOOKING_ENABLED: 'true',
    IDENTITY_VERIFICATION_ENABLED: 'true',
    CLOUD_TICKETING_ENABLED: 'true',
    CLOUD_CHECKIN_ENABLED: 'true',
    TRAVELLER_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  };
  for (const [key, value] of Object.entries(settings)) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    process.env[key] = value;
  }
  const key = 'synthetic-booking-key';
  const row = {
    state: 'ARREARS', provider_request_id: 'synthetic-reference',
    error_category: bookingEvidence(key), completed_ms: Date.now(),
  };
  const passenger = { id: 'child', name: '合成乘客', documentType: 'CN_ID', documentNumber: number() };
  const tx = { query: async () => ({ rows: [row] }) };
  const verify = bookingKey => requireVerifiedPassengers(tx, 'app', 'owner', [passenger], bookingKey);
  assert.deepEqual(await verify(key), ['child']);
  await assert.rejects(verify('another-booking-key'), /重新核验/);
  row.completed_ms -= 16 * 60_000;
  await assert.rejects(verify(key), /重新核验/);
  row.completed_ms = Date.now();
  process.env.IDENTITY_ARREARS_BOOKING_ENABLED = 'false';
  await assert.rejects(verify(key), /核验通过/);
});
