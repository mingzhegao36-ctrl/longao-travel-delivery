import test from 'node:test';
import * as refundForm from '../src/lib/longao/refund-form.ts';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

// Execute actual handlers and ApiError; no browser/network/payment transport.
async function compile(path) {
  return ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
}
const component = await compile('../src/pages/admin/LongaoRefunds.tsx');
const apiExports = {};
vm.runInNewContext(await compile('../src/lib/longao/staff-api.ts'), { exports: apiExports, Error });
const { ApiError } = apiExports;
const fixture = () => ({
  refund: { id: 'refund-1', orderId: 'order-1', state: 'PENDING', version: 1,
    reason: '协商退款', amountFen: 6000, feeFen: 0, feePolicy: 'ADMIN_FULL',
    lines: [1, 2].map(id => ({ ticketId: 'ticket-' + id, nameMasked: '乘客',
      paidFen: 3000, feeFen: 0, refundFen: 3000 })) },
  canReview: true, canExecute: true, executionMode: 'OWNER_CONFIRMED',
  originalPaidFen: 6000, succeededFen: 0,
});
async function setup(detail = fixture()) {
  const slots = [];
  const effects = [];
  const calls = [];
  let cursor = 0;
  let handler;
  const api = { async request(path, method = 'GET', body) {
    calls.push({ path, method, body });
    if (handler) {
      const result = await handler(path, method, body);
      if (result !== undefined) return result;
    }
    if (method === 'GET' && path.startsWith('/admin/refunds?')) return { items: [detail.refund] };
    if (method === 'GET' && path === '/admin/refunds/refund-1') return structuredClone(detail);
    throw new Error('Unexpected request: ' + method + ' ' + path);
  } };
  function memo(value, deps, effect = false) {
    const index = cursor++;
    const old = slots[index];
    if (!old || deps.some((dep, i) => dep !== old.deps[i])) {
      slots[index] = { value, deps };
      if (effect) effects.push(value);
    }
    return slots[index].value;
  }
  const modules = {
    './FeeReturnPanel': { default: 'fee-panel' },
    '@/lib/longao/refund-form': refundForm,
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
        return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
      },
      useRef(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = { current: initial };
        return slots[index];
      },
      useCallback: memo, useEffect: (effect, deps) => memo(effect, deps, true),
    },
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    'react-router-dom': { useSearchParams: () => [new URLSearchParams('order=order-1')] },
    '@/hooks/longao-auth-context': { useLongaoAuth: () => ({ api }) },
    '@/lib/longao/staff-api': { ApiError },
    '@/lib/longao/types': { money: n => String(n), status: s => s, chinaTime: s => s, refundKindLabel: s => s },
    '@/components/BusinessUI': { BusinessModal: 'modal', BusinessTable: 'table', BusinessHeading: 'heading' },
  };
  const exports = {};
  vm.runInNewContext(component, { exports, URLSearchParams, Error, require: name => {
    assert.ok(modules[name], name);
    return modules[name];
  } });
  function render() { cursor = 0; return exports.default(); }
  function all(...args) {
    const value = args.length ? args[0] : render();
    if (Array.isArray(value)) return value.flatMap(node => all(node));
    if (!value || typeof value !== 'object') return [];
    return [value, ...all(value.props?.children ?? null)];
  }
  function text(value) {
    if (Array.isArray(value)) return value.map(text).join('');
    return value && typeof value === 'object' ? text(value.props?.children) : String(value ?? '');
  }
  const button = label => all().find(node => node.type === 'button' && text(node) === label);
  async function flush() {
    render();
    for (const effect of effects.splice(0)) effect();
    await new Promise(resolve => setImmediate(resolve));
    render();
  }
  async function click(label, force = false) {
    const node = button(label);
    assert.ok(node, label);
    if (!force) assert.equal(!!node.props.disabled, false, label);
    node.props.onClick();
    await flush();
  }
  const ui = { all, button, text, calls, flush, click, detail,
    handler: value => { handler = value; },
    reason: value => all().find(node => node.type === 'input').props.onChange({ target: { value } }),
    modal: () => all().find(node => node.type === 'modal'),
    close: () => all().find(node => node.type === 'modal').props.close(),
  };
  await flush();
  await click('查看申请');
  return ui;
}

test('review reason is single-line, bounded and validated before POST', async () => {
  const ui = await setup();
  const input = ui.all().find(node => node.type === 'input');
  assert.equal(input.props.type, 'text');
  assert.equal(input.props.maxLength, 200);
  assert.equal(ui.all().some(node => node.type === 'textarea'), false);
  for (const invalid of ['', '   ', '首行\n次行', '回车\r', '制表\t', '控制\u007f', '字'.repeat(201)]) {
    ui.reason(invalid);
    assert.equal(ui.button('批准申请').props.disabled, true);
    await ui.click('批准申请', true);
  }
  assert.equal(ui.calls.filter(call => call.method === 'POST').length, 0);
  ui.handler((path, method, body) => {
    if (path.endsWith('/review')) {
      assert.equal(body.reason.length, 200);
      assert.equal(body.version, 1);
      ui.detail.refund.state = 'APPROVED';
      ui.detail.refund.version = 2;
      return structuredClone(ui.detail);
    }
  });
  ui.reason('字'.repeat(200));
  await ui.click('批准申请');
  assert.ok(ui.button('核对执行退款'));
  ui.close();
  assert.equal(ui.modal(), undefined);
});

for (const status of [400, 403, 409]) {
  test(`known ${status} rejection unlocks close; conflicts require fresh detail`, async () => {
    const ui = await setup();
    ui.handler(path => {
      if (path.endsWith('/review')) throw new ApiError('BUSINESS_REJECTED', status, '明确拒绝');
    });
    ui.reason('核对原因');
    await ui.click('批准申请');
    assert.equal(ui.button('查询原结果'), undefined);
    assert.match(ui.text(ui.all()), /明确拒绝/);
    if (status === 409) {
      assert.equal(ui.button('批准申请').props.disabled, true);
      ui.detail.refund.version = 2;
      await ui.click('刷新申请');
      ui.reason('已核对新版本');
      ui.handler((path, method, body) => {
        if (path.endsWith('/review')) {
          assert.equal(body.version, 2);
          return structuredClone(ui.detail);
        }
      });
      await ui.click('批准申请');
    }
    ui.close();
    assert.equal(ui.modal(), undefined);
  });
}

for (const [code, status] of [['NETWORK_UNCERTAIN', 0], ['BUSINESS_REJECTED', 503], ['DEPENDENCY_UNAVAILABLE', 408]]) {
  test(`${code}/${status} retains unknown result until successful original recovery`, async () => {
    const ui = await setup();
    ui.handler(path => {
      if (path.endsWith('/review') || path.endsWith('/recover')) throw new ApiError(code, status);
    });
    ui.reason('核对原因');
    await ui.click('批准申请');
    assert.ok(ui.button('查询原结果'));
    assert.equal(ui.button('批准申请'), undefined);
    assert.equal(ui.button('查看申请').props.disabled, true);
    ui.close();
    assert.ok(ui.modal());
    await ui.click('查询原结果');
    ui.close();
    assert.ok(ui.modal());
    ui.handler(path => {
      if (path.endsWith('/recover')) {
        ui.detail.refund.state = 'APPROVED';
        ui.detail.refund.version = 2;
        return structuredClone(ui.detail);
      }
    });
    await ui.click('查询原结果');
    assert.equal(ui.button('查询原结果'), undefined);
    assert.equal(ui.calls.filter(call => call.path.endsWith('/review')).length, 1);
    ui.close();
    assert.equal(ui.modal(), undefined);
  });
}

test('execution requires fresh details and second amount confirmation; busy prevents duplicate submit', async () => {
  const detail = fixture();
  detail.refund.state = 'APPROVED';
  detail.canReview = false;
  const ui = await setup(detail);
  assert.equal(ui.button('确认原路退款'), undefined);
  await ui.click('核对执行退款');
  assert.ok(ui.button('确认原路退款'));
  let finish;
  ui.handler((path, method, body) => {
    if (path.endsWith('/execute')) {
      assert.equal(body.version, 1);
      assert.equal(body.amountFen, 6000);
      return new Promise(resolve => { finish = resolve; });
    }
  });
  await ui.click('确认原路退款');
  ui.close();
  assert.ok(ui.modal());
  assert.equal(ui.button('查询原结果').props.disabled, true);
  assert.equal(ui.calls.filter(call => call.path.endsWith('/execute')).length, 1);
  finish({ ...detail, refund: { ...detail.refund, state: 'PROCESSING', version: 2 } });
  await ui.flush();
  assert.equal(ui.button('确认原路退款'), undefined);
  ui.close();
  assert.equal(ui.modal(), undefined);
});

test('fresh amount change cancels execution confirmation', async () => {
  const detail = fixture();
  detail.refund.state = 'APPROVED';
  const ui = await setup(detail);
  detail.refund.amountFen = 3000;
  detail.refund.version++;
  await ui.click('核对执行退款');
  assert.equal(ui.button('确认原路退款'), undefined);
  assert.match(ui.text(ui.all()), /状态、权限或金额已变化/);
  assert.equal(ui.calls.filter(call => call.method === 'POST').length, 0);
});

test('fee waiver approval requires capability, fees, pending state and a valid reason', async () => {
  for (const patch of [
    { canWaiveRefundFee: false }, { canReview: false },
    { refund: { feeFen: 0 } }, { refund: { state: 'APPROVED' } },
  ]) {
    const detail = fixture();
    const value = { ...detail, canWaiveRefundFee: true, ...patch,
      refund: { ...detail.refund, feeFen: 3000, feePolicy: undefined, ...patch.refund } };
    const ui = await setup(value);
    assert.equal(ui.button('免手续费全款批准'), undefined);
  }
  for (const state of ['PENDING', 'COORDINATION']) {
    const detail = fixture();
    detail.canWaiveRefundFee = true;
    Object.assign(detail.refund, { state, feeFen: 3000, amountFen: 3000, feePolicy: undefined });
    const ui = await setup(detail);
    assert.match(ui.text(ui.all()), /免除手续费 3000，按所选票券 100% 实付金额原路退回\s*6000/);
    assert.equal(ui.button('免手续费全款批准').props.disabled, true);
    await ui.click('免手续费全款批准', true);
    assert.equal(ui.calls.filter(call => call.method === 'POST').length, 0);
    ui.reason('  协商免手续费  ');
    ui.handler((path, method, body) => {
      if (path.endsWith('/review')) {
        assert.deepEqual(JSON.parse(JSON.stringify(body)), {
          version: 1, action: 'APPROVE', waiveFee: true, reason: '协商免手续费',
        });
        Object.assign(detail.refund, { state: 'APPROVED', version: 2, feeFen: 0, amountFen: 6000, feePolicy: 'ADMIN_FULL' });
        return structuredClone(detail);
      }
    });
    await ui.click('免手续费全款批准');
    assert.equal(ui.button('免手续费全款批准'), undefined);
    assert.ok(ui.button('核对执行退款'));
    assert.equal(ui.calls.filter(call => call.method === 'POST').length, 1);
  }
});

test('custom review validates reason and amount, then confirms and executes the server-approved amount', async () => {
  const d = fixture();
  d.canWaiveRefundFee = true;
  const ui = await setup(d);
  const amount = value => ui.all().find(n => n.props.inputMode === 'decimal').props.onChange({ target: { value } });
  amount('60');
  assert.equal(ui.button('按自定义金额批准').props.disabled, true);
  ui.reason('协商批准');
  for (const invalid of ['0', '60.01', '0.001', '1e1']) {
    amount(invalid);
    assert.equal(ui.button('按自定义金额批准').props.disabled, true);
  }
  amount('40.01');
  ui.handler((path, method, body) => {
    if (path.endsWith('/review')) {
      assert.deepEqual({ ...body }, { version: 1, action: 'APPROVE', customAmountFen: 4001, reason: '协商批准' });
      Object.assign(d.refund, { state: 'APPROVED', version: 2, feePolicy: 'ADMIN_CUSTOM', amountFen: 4001, feeFen: 1999 });
      d.canReview = false;
      return structuredClone(d);
    }
    if (path.endsWith('/execute')) {
      assert.deepEqual({ ...body }, { version: 2, amountFen: 4001 });
      d.refund.state = 'SUCCEEDED';
      return structuredClone(d);
    }
  });
  await ui.click('按自定义金额批准');
  assert.equal(ui.button('确认原路退款'), undefined);
  await ui.click('核对执行退款');
  assert.ok(ui.text(ui.modal()).includes('管理员自定义金额退款'));
  await ui.click('确认原路退款');
  assert.equal(ui.calls.filter(c => c.path.endsWith('/execute')).length, 1);
});
