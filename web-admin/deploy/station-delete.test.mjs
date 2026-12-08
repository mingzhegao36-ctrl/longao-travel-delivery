import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { componentHarness } from './helpers/component-harness.mjs';

const file = new URL('../src/pages/admin/StationDeleteModal.tsx', import.meta.url);
class ApiError extends Error {
  constructor(status, message, code = 'BUSINESS_REJECTED') {
    super(message);
    this.code = code;
    this.status = status;
  }
}
async function setup(request, saved, kind = 'stations', errorType = ApiError) {
  const results = [];
  const props = { pending: saved, kind, item: { id: 's', name: '测试站', version: 7 }, api: { request },
    storageKey: 'user-a', persist(entry) { props.pending = entry; }, clearPending(key) {
      if (props.pending?.key !== key) return false;
      props.pending = null;
      return true;
    }, close() { results.push('close'); },
    finish(message) { results.push(message); } };
  const ui = await componentHarness(file, { props, exportName: 'StationDeleteModal', ApiError: errorType });
  await ui.flush();
  return { ui, props, results };
}
test('cancel sends nothing, double click sends once, remounted 404 retry reuses exact original command', async () => {
  const calls = [];
  const timeout = Promise.withResolvers();
  const first = await setup((...args) => { calls.push(args); return timeout.promise; });
  first.ui.button('关闭').props.onClick();
  assert.equal(calls.length, 0);
  const click = first.ui.button('确认删除').props.onClick;
  click();
  click();
  assert.equal(calls.length, 1);
  const original = structuredClone(first.props.pending);
  assert.equal(original.action, 'delete');
  assert.equal(original.version, 7);
  timeout.reject(new ApiError(408, 'timeout'));
  await first.ui.flush();
  assert.deepEqual(structuredClone(first.props.pending), original);
  first.ui.unmount();
  const second = await setup(async (...args) => {
    calls.push(args);
    if (args[0].includes('/results/')) throw new ApiError(404, '未查到');
    if (args[0] === '/admin/catalog') throw new Error('offline');
    return {};
  }, original);
  second.ui.button('核对删除结果').props.onClick();
  await second.ui.flush();
  assert.match(calls[1][0], /action=delete/);
  assert.ok(second.ui.text(second.ui.render()).includes(
    '暂未查到上次删除记录（原请求未生效）。可点「用原请求重试」，或点「放弃本次删除并解锁」恢复操作。'
  ));
  assert.equal(second.props.pending, original);
  second.ui.button('用原请求重试').props.onClick();
  await second.ui.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls[2])), JSON.parse(JSON.stringify(calls[0])));
  assert.equal(second.props.pending, null);
  assert.deepEqual(second.results, ['站点已删除，但目录刷新失败，请手动刷新']);
});
test('409 shown inside dialog, successful lookup refreshes, unmount isolates late completion', async () => {
  const conflict = await setup(async () => { throw new ApiError(409, '站点仍被线路牡丹江引用'); });
  conflict.ui.button('确认删除').props.onClick();
  await conflict.ui.flush();
  assert.match(conflict.ui.text(conflict.ui.render()), /牡丹江/);
  assert.doesNotMatch(conflict.ui.text(conflict.ui.render()), /请点「核对删除结果」/);
  assert.equal(conflict.props.pending, null);
  const entry = { target: 's', action: 'delete', kind: 'stations', key: 'old', version: 1, reason: 'old' };
  const calls = [];
  const found = await setup(async path => { calls.push(path); return {}; }, entry);
  found.ui.button('核对删除结果').props.onClick();
  await found.ui.flush();
  assert.equal(found.props.pending, null);
  assert.deepEqual(found.results, ['站点已删除']);
  assert.equal(calls.length, 2);
  const late = Promise.withResolvers();
  const gone = await setup(() => late.promise, entry);
  gone.ui.button('核对删除结果').props.onClick();
  gone.ui.unmount();
  late.resolve({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(gone.props.pending, entry);
  assert.deepEqual(gone.results, []);
});
test('route choices retain selected historical ids only and reject archived IDs on save', async () => {
  const src = await readFile(new URL('../src/lib/longao/catalog-form.ts', import.meta.url), 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
  const { routeStationChoices, catalogPayload, blankCatalogForm } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
  const catalog = { stations: [{ id: 'a', enabled: true }, { id: 'b', enabled: false }], archivedStationNames: { c: '旧站' } };
  assert.deepEqual(routeStationChoices(catalog, ['b', 'c']), ['a', 'b', 'c']);
  assert.deepEqual(routeStationChoices(catalog, []), ['a']);
  assert.throws(() => catalogPayload('routes', { ...blankCatalogForm(), enabled: false, stationIds: ['a', 'c'] }, catalog), /已删除/);
  const view = await readFile(new URL('../src/pages/admin/LongaoCatalog.tsx', import.meta.url), 'utf8');
  assert.match(view, /setDeleting\(selected.id\)/);
  assert.match(view, /setDeleting\(item.id\)/);
});

test('retry keeps the exact command across authentication failure until a new session finds the receipt', async () => {
  const entry = { key: 'original', action: 'delete', kind: 'stations', target: 's', version: 7, reason: '原原因' };
  for (const [status, code] of [[403, 'CSRF_INVALID'], [401, 'SESSION_EXPIRED'], [408, 'BUSINESS_REJECTED'],
    [400, 'CSRF_INVALID'], [422, 'SESSION_EXPIRED'], [404, 'DEPENDENCY_UNAVAILABLE']]) {
    const calls = [];
    const first = await setup(async (...args) => {
      calls.push(args);
      if (args[0].includes('/results/')) throw new ApiError(404, '暂未查到');
      throw new ApiError(status, '需要重新核对', code);
    }, entry);
    first.ui.button('核对删除结果').props.onClick();
    await first.ui.flush();
    first.ui.button('用原请求重试').props.onClick();
    await first.ui.flush();
    assert.deepEqual(structuredClone(calls[1]), ['/admin/catalog/stations/s/delete', 'POST',
      { version: 7, reason: '原原因' }, 'original']);
    assert.equal(first.props.pending, entry);
    first.ui.unmount();
    const again = await setup(async path => { calls.push([path]); return {}; }, first.props.pending);
    again.ui.button('核对删除结果').props.onClick();
    await again.ui.flush();
    assert.equal(calls[2][0], calls[0][0]);
    assert.equal(again.props.pending, null);
    assert.deepEqual(again.results, ['站点已删除']);
    again.ui.unmount();
  }
});

test('route delete restores the original route command across a timeout and lookup', async () => {
  const calls = [];
  const first = await setup(async (...args) => {
    calls.push(args);
    throw new ApiError(504, '网络超时');
  }, null, 'routes');
  assert.match(first.ui.text(first.ui.render()), /确认删除线路「测试站」？删除后将从列表与排班中永久隐藏，历史订单仍保留原线路名。/);
  first.ui.button('确认删除').props.onClick();
  await first.ui.flush();
  const entry = first.props.pending;
  assert.equal(entry.kind, 'routes');
  assert.deepEqual(calls[0].slice(0, 2), ['/admin/catalog/routes/s/delete', 'POST']);
  assert.equal(entry.reason, '清理无效/测试线路');
  first.ui.unmount();
  const restored = await setup(async (...args) => {
    calls.push(args);
    if (args[0].includes('/results/')) throw new ApiError(404, '未查到原请求');
    return {};
  }, entry, 'routes');
  restored.ui.button('核对删除结果').props.onClick();
  await restored.ui.flush();
  assert.equal(calls[1][0], '/admin/catalog/results/' + entry.key + '?action=delete&kind=routes&target=s');
  restored.ui.button('用原请求重试').props.onClick();
  await restored.ui.flush();
  assert.deepEqual(structuredClone(calls[2]), structuredClone(calls[0]));
  assert.deepEqual(restored.results, ['线路已删除']);
});

test('route business conflict unlocks editing while 503 keeps the recoverable command', async () => {
  for (const status of [409, 503]) {
    const uiState = await setup(async () => {
      throw new ApiError(status, status === 409 ? '线路仍处于启用状态，请先停用后再删除' : '服务暂不可用');
    }, null, 'routes');
    uiState.ui.button('确认删除').props.onClick();
    await uiState.ui.flush();
    if (status === 409) {
      assert.equal(uiState.props.pending, null);
      assert.match(uiState.ui.text(uiState.ui.render()), /先停用后再删除/);
    } else {
      assert.equal(uiState.props.pending.kind, 'routes');
    }
    uiState.ui.unmount();
  }
});

test('station submit with a 503 and retry with a network failure both retain the command and explain recovery', async () => {
  const source = await readFile(new URL('../src/lib/longao/staff-api.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const { ApiError: StaffError } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
  let attempts = 0;
  const { ui, props } = await setup(async path => {
    if (path.includes('/results/')) throw new StaffError('RESOURCE_NOT_FOUND', 404);
    attempts++;
    if (attempts === 1) throw new StaffError('DEPENDENCY_UNAVAILABLE', 503);
    throw new StaffError('NETWORK_UNCERTAIN', 0);
  }, undefined, 'stations', StaffError);
  ui.button('确认删除').props.onClick();
  await ui.flush();
  const original = props.pending;
  assert.ok(original?.key);
  assert.equal(ui.button('放弃本次删除并解锁').props.disabled, false);
  assert.equal(ui.button('用原请求重试'), undefined);
  assert.match(ui.text(ui.render()), /服务暂时不可用，请稍后重试或联系管理员检查服务状态。 请点「核对删除结果」/);
  ui.button('核对删除结果').props.onClick();
  await ui.flush();
  ui.button('用原请求重试').props.onClick();
  await ui.flush();
  assert.equal(attempts, 2);
  assert.equal(props.pending, original);
  assert.match(ui.text(ui.render()), /请点「核对删除结果」确认是否已生效。若未查到记录，可用原请求重试。也可直接放弃本次删除并解锁。/);
});

test('permanent trip removal shows the trip, preserves the request key and recovers its deletion receipt', async () => {
  const calls = [];
  const first = await setup(async (...args) => {
    calls.push(args);
    throw new ApiError(503, '延迟确认');
  }, null, 'trips');
  first.props.label = '直通车 · 2028-02-29 09:00';
  assert.match(first.ui.text(first.ui.render()), /直通车 · 2028-02-29 09:00/);
  first.ui.button('确认删除').props.onClick();
  await first.ui.flush();
  const entry = first.props.pending;
  assert.equal(entry.kind, 'trips');
  assert.equal(calls[0][0], '/admin/catalog/trips/s/delete');
  assert.deepEqual(structuredClone(calls[0][2]), { version: 7, reason: entry.reason });
  assert.equal(calls[0][3], entry.key);
  first.ui.unmount();
  const restored = await setup(async (...args) => {
    calls.push(args);
    return args[0].includes('/results/') ? { result: { deleted: true } } : { trips: [], routes: [], stations: [] };
  }, entry, 'trips');
  restored.ui.button('核对删除结果').props.onClick();
  await restored.ui.flush();
  assert.equal(calls[1][0], '/admin/catalog/results/' + entry.key + '?action=delete&kind=trips&target=s');
  assert.deepEqual(restored.results, ['班次已删除']);
});
