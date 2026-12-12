import test from 'node:test';
import * as refundForm from '../src/lib/longao/refund-form.ts';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

// Execute the real component's handlers with a small hook/JSX VM adapter.
// This tests interaction state, not browser layout or real payment transport.
const source = await readFile(new URL('../src/pages/admin/OrderActions.tsx', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
} }).outputText;
function setup(canWaiveRefundFee = true, options = {}) {
  const state = [];
  const storage = new Map();
  const calls = [];
  let cursor = 0;
  const element = (type, props) => ({ type, props });
  if (options.pending) storage.set('longao.web.refund.apply.admin.order', JSON.stringify(options.pending));
  const detail = { id: 'order', status: 'PAID', canApply: true, canWaiveRefundFee, tickets: [
    ...Array.from({ length: 5 }, (_, i) => ({ id: 'ticket-' + i, state: 'ISSUED', nameMasked: '乘客' + i, unitFareFen: 3000 })),
    { id: 'checked-in', state: 'CHECKED_IN', nameMasked: '已核销', unitFareFen: 3000 },
  ], ...options.detail };
  const api = { request: async (url, method, body) => {
    calls.push({ url, method, body });
    if (options.request) {
      const result = await options.request(url, method, body);
      if (result !== undefined) return result;
    }
    if (url.endsWith('/quote')) return { priceToken: 'quote-' + calls.length,
      amountFen: body.ticketIds.length * 3000, feeFen: 0,
      lines: body.ticketIds.map(ticketId => ({ ticketId, nameMasked: ticketId, paidFen: 3000, feeFen: 0, refundFen: 3000 })),
    };
    return { id: 'refund' };
  } };
  const modules = {
    '@/lib/longao/refund-form': refundForm,
    'react': { useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
    }, useRef(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = { current: initial };
      return state[index];
    }, useEffect(effect, deps) {
      const index = cursor++;
      const previous = state[index];
      if (!previous || deps.some((value, offset) => value !== previous.deps[offset])) {
        previous?.cleanup?.();
        state[index] = { deps, cleanup: effect() };
      }
    } },
    'react/jsx-runtime': { jsx: element, jsxs: element },
    'react-router-dom': { Link: 'link' },
    '@/hooks/longao-auth-context': { useLongaoAuth: () => ({ api, me: { principal: { staffId: 'admin' } } }) },
    '@/lib/longao/staff-api': { ApiError: class extends Error {} },
    '@/lib/longao/types': { money: value => '¥' + (value / 100).toFixed(2) },
    '@/components/BusinessUI': { BusinessTable: 'table' },
  };
  const exports = {};
  let scheduled;
  const window = { setTimeout(fn) { scheduled = fn; return fn; }, clearTimeout(fn) { if (scheduled === fn) scheduled = undefined; } };
  vm.runInNewContext(code, { window, exports, require: name => {
    assert.ok(modules[name], name);
    return modules[name];
  }, crypto: { randomUUID: () => 'stable-request-key' }, sessionStorage: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
  } });
  function render() { cursor = 0; return exports.default({ detail, refresh: async () => {} }); }
  function all(...args) {
    const value = args.length ? args[0] : render();
    if (Array.isArray(value)) return value.flatMap(all);
    if (!value || typeof value !== 'object') return [];
    return [value, ...all(value.props?.children)];
  }
  function text(value) {
    if (Array.isArray(value)) return value.map(text).join('');
    return value && typeof value === 'object' ? text(value.props?.children) : String(value ?? '');
  }
  function button(label) { return all().find(node => node.type === 'button' && text(node) === label); }
  async function click(label) {
    const node = button(label);
    assert.ok(node, label);
    assert.equal(Boolean(node.props.disabled), false, label);
    node.props.onClick();
    await new Promise(resolve => setImmediate(resolve));
  }
  function reason(value) { all().find(node => node.type === 'input' && node.props.maxLength === 200).props.onChange({ target: { value } }); }
  async function settleQuote() {
    render();
    const invoke = scheduled;
    scheduled = undefined;
    invoke?.();
    await new Promise(resolve => setImmediate(resolve));
  }
  return { all, text, button, click, reason, calls, storage, settleQuote };
}

test('a late quote cannot overwrite the new passenger selection', async () => {
  let finish;
  const ui = setup(true, {
    request: async (_, __, body) => {
      if (body.ticketIds.length === 5) await new Promise(resolve => { finish = resolve; });
    },
  });
  await ui.settleQuote();
  assert.equal(typeof finish, 'function');
  ui.all().find(node => node.props?.type === 'checkbox').props.onChange({ target: { checked: false } });
  await ui.settleQuote();
  const total = () => ui.text(ui.all().find(node => node.type === 'p' && ui.text(node).includes('合计应退')));
  assert.match(total(), /120\.00/);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(total(), /120\.00/);
  assert.equal(ui.calls.length, 2);
  assert.ok(ui.button('全款退款（免手续费）').props.disabled);
});

for (const count of [1, 3, 5]) {
  test(`Web selects ${count} tickets and requires a reason and second confirmation`, async () => {
    const ui = setup();
    assert.equal(ui.button('确认金额并提交退票申请'), undefined);
    assert.equal(ui.all().filter(node => node.type === 'input' && node.props.type === 'checkbox'
      && node.props.checked).length, 5);
    await ui.click('取消全选');
    if (count === 5) await ui.click('全选可退票');
    else for (let index = 0; index < count; index++) {
      ui.all().filter(node => node.type === 'input' && node.props.type === 'checkbox')[index]
        .props.onChange({ target: { checked: true } });
    }
    assert.equal(ui.all().filter(node => node.type === 'input' && node.props.type === 'checkbox').length, 5);
    assert.equal(ui.button('确认金额并提交退票申请'), undefined);
    ui.reason('协商免手续费');
    await ui.settleQuote();
    assert.equal(ui.calls[0].body.ticketIds.length, count);
    assert.equal(ui.calls[0].body.feePolicy, 'ADMIN_FULL');
    assert.equal(ui.button('确认金额并提交退票申请'), undefined);
    await ui.click('全款退款（免手续费）');
    assert.match(ui.text(ui.all().find(node => node.props?.role === 'alert')), /退款原因：协商免手续费/);
    assert.equal(ui.calls.length, 1);
    await ui.click('确认金额并提交退票申请');
    assert.equal(ui.calls.length, 2);
    assert.equal(ui.calls[1].body.ticketIds.length, count);
    assert.equal(ui.calls[1].body.feePolicy, 'ADMIN_FULL');
    assert.equal(ui.calls[1].body.reason, '协商免手续费');
    assert.equal(ui.storage.size, 0);
    assert.equal(ui.all().find(node => node.type === 'link').props.to, '/admin/refunds?order=order');
  });
}
test('changing selection or reason clears the prior amount confirmation', async () => {
  const ui = setup();
  await ui.click('全选可退票');
  ui.reason('原原因');
  await ui.settleQuote();
  await ui.click('全款退款（免手续费）');
  ui.reason('新原因');
  assert.equal(ui.button('确认金额并提交退票申请'), undefined);
  await ui.settleQuote();
  await ui.click('全款退款（免手续费）');
  await ui.click('取消全选');
  assert.equal(ui.button('确认金额并提交退票申请'), undefined);
  assert.equal(ui.calls.filter(call => call.url.endsWith('/apply')).length, 0);
});
test('staff without the waiver capability quotes the standard policy', async () => {
  const ui = setup(false);
  await ui.click('全选可退票');
  ui.reason('普通申请');
  await ui.settleQuote();
  assert.equal(ui.calls[0].body.feePolicy, 'STANDARD');
});

test('unpaid, cancelled, refunded, ticketless and disallowed orders hide new refund form', () => {
  for (const detail of [
    { status: 'AWAITING_PAYMENT' }, { status: 'CANCELLED' }, { status: 'REFUNDED' },
    { tickets: [] }, { tickets: [{ id: 'used', state: 'CHECKED_IN' }] },
    { tickets: [{ id: 'refunded', state: 'REFUNDED' }] }, { canApply: false, canWaiveRefundFee: false },
  ]) {
    const ui = setup(true, { detail });
    assert.equal(ui.button('试算退票金额'), undefined);
    assert.equal(ui.button('全选可退票'), undefined);
    assert.equal(ui.calls.length, 0);
  }
});

test('unknown application survives remount; queries original request even when order no longer has refundable tickets', async () => {
  const ui = setup(true, { request: url => {
    if (url.endsWith('/apply')) throw new Error('lost response');
  } });
  await ui.click('全选可退票');
  ui.reason('协商免手续费');
  await ui.settleQuote();
  await ui.click('全款退款（免手续费）');
  await ui.click('确认金额并提交退票申请');
  assert.ok(ui.button('核对原退票申请'));
  assert.equal(ui.all().find(node => node.type === 'link'), undefined);
  assert.equal(ui.button('试算退票金额'), undefined);
  const pending = JSON.parse([...ui.storage.values()][0]);
  assert.equal(pending.feePolicy, 'ADMIN_FULL');
  const restored = setup(true, { pending, detail: { canApply: false, tickets: [] },
    request: url => {
      assert.ok(url.endsWith('/requests/' + pending.requestKey));
      return { refund: { id: 'original-refund' } };
    },
  });
  await restored.click('核对原退票申请');
  assert.equal(restored.calls.length, 1);
  assert.equal(restored.storage.size, 0);
  assert.equal(restored.button('核对原退票申请'), undefined);
  assert.equal(restored.all().find(node => node.type === 'link').props.to, '/admin/refunds?order=order');
});

test('absent original result retries the identical application payload and idempotency key', async () => {
  const pending = { requestKey: 'original-key-123456', priceToken: 'original-price',
    ticketIds: ['ticket-0'], reason: '原原因', feePolicy: 'ADMIN_FULL' };
  const ui = setup(true, { pending, request: url => {
    if (url.includes('/requests/')) return { refund: null };
  } });
  await ui.click('核对原退票申请');
  assert.equal(ui.calls.length, 2);
  assert.ok(ui.calls[0].url.endsWith('/requests/' + pending.requestKey));
  assert.deepEqual(JSON.parse(JSON.stringify(ui.calls[1].body)), pending);
  assert.equal(ui.storage.size, 0);
});

test('custom quote validates decimal input, invalidates edited quotes and persists the exact confirmed request', async () => {
  const lines = [247, 247, 247, 247, 246].map((refundFen, i) => ({
    ticketId: 'ticket-' + i, nameMasked: '乘客', paidFen: 3000, feeFen: 3000 - refundFen, refundFen,
  }));
  const quote = { priceToken: 'custom-token', amountFen: 1234, feeFen: 13766, lines };
  const ui = setup(true, { request(url) {
    if (url.endsWith('/quote')) return quote;
    if (url.endsWith('/apply')) throw new Error('fixture disconnect');
  } });
  const mode = value => ui.all().find(n => n.type === 'select').props.onChange({ target: { value } });
  const amount = value => ui.all().find(n => n.props.inputMode === 'decimal').props.onChange({ target: { value } });
  mode('ADMIN_CUSTOM');
  ui.reason('协商金额');
  for (const invalid of ['', '0', '-1', '150.01', '1.234', '1e1']) {
    amount(invalid);
    assert.equal(ui.button('确认金额并提交退票申请'), undefined);
  }
  amount('12.34');
  await ui.settleQuote();
  assert.equal(ui.calls.at(-1).body.feePolicy, 'ADMIN_CUSTOM');
  assert.equal(ui.calls.at(-1).body.customAmountFen, 1234);
  await ui.click('核对并申请退款');
  const confirm = () => ui.all().find(n => n.props.role === 'alert');
  assert.match(ui.text(confirm()), /管理员自定义金额退款 · 退回 ¥12.34 · 手续费 ¥137.66/);
  amount('12.35');
  assert.equal(confirm(), undefined);
  assert.equal(ui.button('核对并申请退款'), undefined);
  amount('12.34');
  await ui.settleQuote();
  mode('ADMIN_FULL');
  assert.equal(ui.button('核对并申请退款'), undefined);
  mode('ADMIN_CUSTOM');
  await ui.settleQuote();
  await ui.click('核对并申请退款');
  await ui.click('确认金额并提交退票申请');
  const body = ui.calls.at(-1).body;
  assert.equal(body.customAmountFen, 1234);
  assert.equal(body.feePolicy, 'ADMIN_CUSTOM');
  assert.equal(body.priceToken, 'custom-token');
  const pending = JSON.parse([...ui.storage.values()][0]);
  assert.equal(pending.customAmountFen, 1234);
  const restored = setup(true, { pending, request: url => url.includes('/requests/') ? { refund: null } : undefined });
  await restored.click('核对原退票申请');
  assert.deepEqual(JSON.parse(JSON.stringify(restored.calls.at(-1).body)), pending);
});

test('order actions select positive remaining balances and display the compensated fare', async () => {
  const ui = setup(true, { detail: { tickets: [
    { id: 'a', state: 'ISSUED', unitFareFen: 3000, refundableFen: 2000, careRefundedFen: 1000 },
    { id: 'b', state: 'ISSUED', unitFareFen: 1000, refundableFen: 0, careRefundedFen: 1000 },
  ] } });
  assert.equal(ui.all().filter(n => n.props.type === 'checkbox' && n.props.checked).length, 1);
  assert.ok(ui.all().some(n => ui.text(n).includes('可退 ¥20.00（原票 ¥30.00）')));
  ui.all().find(n => n.type === 'select').props.onChange({ target: { value: 'ADMIN_CUSTOM' } });
  ui.reason('复核余款');
  const amount = value => ui.all().find(n => n.props.inputMode === 'decimal').props.onChange({ target: { value } });
  amount('20.01');
  assert.equal(ui.button('确认金额并提交退票申请'), undefined);
  amount('20.00');
  await ui.settleQuote();
  assert.deepEqual([...ui.calls.at(-1).body.ticketIds], ['a']);
});
