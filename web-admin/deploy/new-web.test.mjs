import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

async function sourceModule(path) {
  const input = await readFile(new URL(path, import.meta.url), 'utf8');
  const output = ts.transpileModule(input, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  }).outputText;
  return import('data:text/javascript;base64,' + Buffer.from(output).toString('base64'));
}
const { createStaffApi } = await sourceModule('../src/lib/longao/staff-api.ts');
const { canOpenBusiness } = await sourceModule('../src/lib/longao-business.ts');
const response = (value, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json' },
});

test('new Web login and writes use mini API with CSRF and idempotency', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return response({ csrfToken: calls.length === 1 ? 'challenge' : 'session-csrf' });
  });
  const api = createStaffApi();
  await api.login('fixture', 'isolated-test-only');
  await api.request('/admin/mini-home', 'POST', { version: 1 }, 'fixture-key');
  assert.deepEqual(calls.map(call => call.url), [
    '/api/admin-auth/csrf', '/api/admin-auth/login', '/api/admin/mini-home',
  ]);
  assert.equal(calls[1].options.headers['X-CSRF-Token'], 'challenge');
  assert.equal(calls[2].options.headers['X-CSRF-Token'], 'session-csrf');
  assert.equal(calls[2].options.headers['Idempotency-Key'], 'fixture-key');
  assert.equal(calls[2].options.credentials, 'same-origin');
});

test('expired session clears identity; failed password is not session expiration', async t => {
  let expired = 0;
  let code = 'AUTH_FAILED';
  t.mock.method(globalThis, 'fetch', async () => response({ code }, 401));
  const api = createStaffApi(() => expired++);
  await assert.rejects(api.request('/admin/orders'));
  assert.equal(expired, 0);
  code = 'SESSION_EXPIRED';
  await assert.rejects(api.request('/admin/orders'));
  assert.equal(expired, 1);
});

test('old response cannot enter a cleared employee session', async t => {
  let release;
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { release = resolve; }));
  const api = createStaffApi();
  const pending = api.request('/admin/orders');
  api.clear();
  release(response({ items: [{ id: 'old-session-record' }] }));
  await assert.rejects(pending, error => error.code === 'SESSION_EXPIRED');
});

test('trip-scoped employee cannot open platform catalog or fleet', () => {
  const me = { principal: { grants: [
    { role: 'ADMIN', permission: 'admin.orders.read', scope: { kind: 'TRIP', id: 't1' } },
    { role: 'ADMIN', permission: 'admin.catalog', scope: { kind: 'TRIP', id: 't1' } },
  ] } };
  assert.equal(canOpenBusiness(me, 'orders'), true);
  for (const page of ['buses', 'routes', 'schedules', 'stations', 'mini-home']) {
    assert.equal(canOpenBusiness(me, page), false);
  }
  assert.equal(canOpenBusiness(null, 'overview'), false);
});

test('uncertain mutation recovers original result before another write', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    if (calls.length === 1) throw new Error('lost response');
    return response({ result: { id: 'saved-once' } });
  });
  const api = createStaffApi();
  await assert.rejects(api.mutation('/admin/staff', 'POST', 'staff.create', 'employee', {}));
  const value = await api.mutation('/admin/staff', 'POST', 'staff.create', 'employee', {});
  assert.equal(value.id, 'saved-once');
  assert.equal(calls.filter(call => call.options.method === 'POST').length, 1);
  assert.match(calls[1].url, /^\/api\/admin\/operations\/by-request\//);
});
