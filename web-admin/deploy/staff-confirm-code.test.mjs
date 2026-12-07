import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../src/lib/longao/staff-api.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
const { createStaffApi } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
const response = (value, status = 200) => new Response(JSON.stringify(value), { status });

test('confirmation code request carries only optional UUID, session CSRF and no-store', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return response({ csrfToken: 'fixture-csrf' });
  });
  const api = createStaffApi();
  await api.me();
  await api.staffConfirmCode();
  await api.staffConfirmCode('00112233-4455-6677-8899-aabbccddeeff');
  for (const call of calls.slice(1)) {
    assert.equal(call.url, '/api/admin/staff-confirm-code');
    assert.equal(call.options.method, 'POST');
    assert.equal(call.options.cache, 'no-store');
    assert.equal(call.options.credentials, 'same-origin');
    assert.equal(call.options.headers['X-CSRF-Token'], 'fixture-csrf');
    assert.ok(!call.options.headers['Idempotency-Key']);
  }
  assert.deepEqual(JSON.parse(calls[1].options.body), {});
  assert.deepEqual(JSON.parse(calls[2].options.body), { requestId: '00112233-4455-6677-8899-aabbccddeeff' });
});

test('confirmation errors are readable and clear session rejects late image data', async t => {
  for (const code of ['WXACODE_CONFIG_INVALID', 'WXACODE_UPSTREAM_FAILED']) {
    t.mock.method(globalThis, 'fetch', async () => response({ code }, 503));
    await assert.rejects(createStaffApi().staffConfirmCode(), error => {
      assert.equal(error.code, code);
      assert.match(error.message, /小程序码/);
      return true;
    });
    t.mock.restoreAll();
  }
  let release;
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { release = resolve; }));
  const api = createStaffApi();
  const result = api.staffConfirmCode();
  api.clear();
  release(response({ imageDataUrl: 'data:image/png;base64,fixture' }));
  await assert.rejects(result, error => error.code === 'SESSION_EXPIRED');
});

test('code panel stays confined to system page permission branch and never caches credentials', async () => {
  const tools = await readFile(new URL('../src/pages/admin/LongaoTools.tsx', import.meta.url), 'utf8');
  const panel = await readFile(new URL('../src/components/StaffConfirmCodePanel.tsx', import.meta.url), 'utf8');
  assert.match(tools, /page === 'system'[\s\S]*principal.role === 'ADMIN'/);
  assert.match(tools, /\['admin.accounts.manage', 'admin.catalog'\]\.includes\(grant.permission\)/);
  assert.match(tools, /grant.scope.kind === 'PLATFORM' && grant.scope.id === '\*'/);
  assert.match(panel, /不含本人确认凭证/);
  assert.match(panel, /download="staff-confirm.png"/);
  assert.match(panel, /role="alert"/);
  assert.match(panel, /generation === epoch.current/);
  assert.doesNotMatch(panel + source, /proofNonce|localStorage|sessionStorage|getClipboardData/);
});
