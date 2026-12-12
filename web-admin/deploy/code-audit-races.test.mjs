import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { componentHarness } from './helpers/component-harness.mjs';

const code = ts.transpileModule(await readFile(new URL('../src/lib/longao/staff-api.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
const { createStaffApi } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
for (const status of [200, 401]) {
  test('old ' + status + ' response body cannot expose data or expire a new Web session', async t => {
    const body = deferred();
    let expired = 0;
    t.mock.method(globalThis, 'fetch', async () => ({ ok: status === 200, status, json: () => body.promise }));
    const api = createStaffApi(() => { expired++; });
    const pending = api.request('/admin/orders');
    await new Promise(resolve => setImmediate(resolve));
    api.clear();
    body.resolve(status === 200 ? { items: ['old-private'] } : { code: 'SESSION_EXPIRED' });
    await assert.rejects(pending, error => error.code === 'SESSION_EXPIRED');
    assert.equal(expired, 0);
  });
}
test('superseded login challenge cannot send old credentials or replace new CSRF', async t => {
  const body = deferred();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push({ path, options });
    if (calls.length === 1) return { ok: true, status: 200, json: () => body.promise };
    return new Response(JSON.stringify({ csrfToken: 'new-csrf' }));
  });
  const api = createStaffApi();
  const old = api.login('old', 'fictional-secret');
  await new Promise(resolve => setImmediate(resolve));
  await api.login('new', 'fictional-new-secret');
  body.resolve({ csrfToken: 'old-csrf' });
  await assert.rejects(old, error => error.code === 'SESSION_EXPIRED');
  assert.equal(calls.filter(call => call.path.endsWith('/login')).length, 1);
  await api.request('/admin-auth/activity', 'POST', {});
  assert.equal(calls.at(-1).options.headers['X-CSRF-Token'], 'new-csrf');
});

const refund = {
  refund: { id: 'r1', orderId: 'o1', state: 'PENDING', version: 1, amountFen: 100, feeFen: 0,
    reason: 'fixture', lines: [] },
  canReview: true, originalPaidFen: 100, succeededFen: 0,
};
test('refund list ignores old query results, actions cannot double-submit or write after unmount', async () => {
  const old = deferred();
  const action = deferred();
  let posts = 0;
  let deferList = false;
  const api = { request: async (path, method) => {
    if (method === 'POST') { posts++; return action.promise; }
    if (path.includes('?')) {
      if (deferList && path.includes('orderId=o1')) return old.promise;
      return { items: [{ ...refund.refund, orderNo: path.includes('o2') ? 'new-order' : 'old-order' }] };
    }
    return structuredClone(refund);
  } };
  const context = { auth: { api }, query: 'order=o1' };
  const ui = await componentHarness(new URL('../src/pages/admin/LongaoRefunds.tsx', import.meta.url), context);
  await ui.flush();
  deferList = true;
  ui.button('刷新列表').props.onClick();
  context.query = 'order=o2';
  await ui.flush();
  old.resolve({ items: [{ ...refund.refund, orderNo: 'stale-order' }] });
  await ui.flush();
  assert.match(ui.text(ui.render()), /new-order/);
  assert.doesNotMatch(ui.text(ui.render()), /stale-order/);
  ui.button('查看申请').props.onClick();
  await ui.flush();
  ui.all().find(node => node.type === 'input').props.onChange({ target: { value: 'reason' } });
  const click = ui.button('批准申请').props.onClick;
  click();
  click();
  assert.equal(posts, 1);
  ui.unmount();
  const writes = ui.writes;
  action.resolve({ ...refund, refund: { ...refund.refund, state: 'APPROVED' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.writes, writes);
});
test('order detail refresh cannot reopen a closed dialog', async () => {
  const detail = {
    id: 'o1', orderNo: 'order', contact: {}, tickets: [], events: [], rebookings: [],
  };
  const pending = deferred();
  let slow = false;
  const context = { auth: { api: { request: async path => {
    if (path.includes('?')) return { items: [{ id: 'o1', orderNo: 'order' }] };
    return slow ? pending.promise : detail;
  } } } };
  const ui = await componentHarness(new URL('../src/pages/admin/LongaoOrders.tsx', import.meta.url), context);
  await ui.flush();
  ui.button('查看详情').props.onClick();
  await ui.flush();
  slow = true;
  const refresh = ui.all().find(node => node.type === 'actions').props.refresh();
  ui.all().find(node => node.type === 'modal').props.close();
  pending.resolve(detail);
  await refresh;
  await ui.flush();
  assert.equal(ui.all().some(node => node.type === 'modal'), false);
});
test('editing a new refund clears old success and same-frame clicks issue one request', async () => {
  let posts = 0;
  const quote = { priceToken: 'fixture', lines: [], amountFen: 100, feeFen: 0 };
  const context = {
    auth: { me: { principal: { staffId: 'staff' } }, api: { request: async path => {
      if (path.endsWith('/quote')) return quote;
      posts++;
      return {};
    } } },
    props: { detail: { id: 'o1', canApply: true, status: 'PAID', tickets: [{ id: 't1', state: 'ISSUED', unitFareFen: 100 }] },
      refresh: async () => {} },
  };
  const ui = await componentHarness(new URL('../src/pages/admin/OrderActions.tsx', import.meta.url), context);
  await ui.flush();
  ui.button('全选可退票').props.onClick();
  const reason = () => ui.all().find(node => node.type === 'input' && node.props.maxLength === 200);
  reason().props.onChange({ target: { value: 'reason' } });
  await ui.flush();
  await new Promise(resolve => setTimeout(resolve, 300));
  await ui.flush();
  ui.button('核对并申请退款').props.onClick();
  const submit = ui.button('确认金额并提交退票申请').props.onClick;
  submit();
  submit();
  await ui.flush();
  assert.equal(posts, 1);
  assert.match(ui.text(ui.render()), /退票申请已登记/);
  reason().props.onChange({ target: { value: 'edited' } });
  assert.doesNotMatch(ui.text(ui.render()), /退票申请已登记/);
});
test('PNG panel clears on API replacement and late old completion cannot unlock new request', async () => {
  const old = deferred();
  const fresh = deferred();
  const context = { props: { api: { staffConfirmCode: () => old.promise } } };
  const ui = await componentHarness(new URL('../src/components/StaffConfirmCodePanel.tsx', import.meta.url), context);
  await ui.flush();
  const submit = () => ui.all().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  submit();
  context.props.api = { staffConfirmCode: () => fresh.promise };
  await ui.flush();
  submit();
  old.resolve({ imageDataUrl: 'old-png' });
  await ui.flush();
  assert.equal(ui.button('正在生成…').props.disabled, true);
  assert.equal(ui.all().some(node => node.type === 'img'), false);
  ui.unmount();
  const writes = ui.writes;
  fresh.resolve({ imageDataUrl: 'new-png' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.writes, writes);
});
