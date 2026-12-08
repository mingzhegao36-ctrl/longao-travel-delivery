import assert from 'node:assert/strict';
import test from 'node:test';
import { componentHarness } from './helpers/component-harness.mjs';

const src = path => new URL('../src/' + path, import.meta.url);
const storageKey = 'longao.web.catalog.pending.admin-a';
const newer = { key: 'new-delete', action: 'delete', kind: 'stations', target: 's', version: 1, reason: '清理' };
const catalog = { routes: [], trips: [], stations: [{ id: 's', name: '旧站', enabled: true, version: 1 }] };
class ApiError extends Error {
  status = 409;
}
async function page(storage, request, kind = 'stations') {
  const ui = await componentHarness(src('pages/admin/LongaoCatalog.tsx'), {
    storage, ApiError, props: { kind }, auth: { me: { principal: { staffId: 'admin-a' } }, api: { request } },
    selectComponent: exports => exports.default({ kind }).type,
    sources: {
      './use-pending-request': src('pages/admin/use-pending-request.ts'),
      './use-catalog-directory': src('pages/admin/use-catalog-directory.ts'),
      '@/lib/longao/catalog-form': src('lib/longao/catalog-form.ts'),
    },
    modules: {
      './StationDeleteModal': { StationDeleteModal: 'station-delete' },
      './TripImpact': { default: 'trip-impact' }, '@/components/LongaoTripDriver': { LongaoTripDriver: 'driver' },
    },
  });
  await ui.flush();
  return ui;
}
const library = ui => ui.all().find(n => n.type === 'station-library').props;
const startEdit = ui => library(ui).edit(library(ui).stations[0]);
async function beginSave(ui) {
  startEdit(ui);
  ui.all().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await ui.flush();
  assert.ok(!ui.button('确认保存'));
}
for (const outcome of ['success', 'conflict']) {
  test('late save ' + outcome + ' after navigation preserves the new deletion and makes no state writes', async () => {
    const storage = new Map();
    const late = Promise.withResolvers();
    const requests = [];
    const old = await page(storage, async (path, method) => {
      requests.push(path);
      return method === 'POST' ? late.promise : catalog;
    });
    await beginSave(old);
    const saveKey = JSON.parse(storage.get(storageKey)).key;
    old.unmount();
    const writes = old.writes;
    const next = await page(storage, async path => {
      if (path.startsWith('/admin/catalog/results/')) assert.ok(path.includes(saveKey));
      return catalog;
    });
    next.button('查询原保存结果').props.onClick();
    await next.flush();
    assert.equal(storage.has(storageKey), false);
    library(next).remove(library(next).stations[0]);
    const modal = next.all().find(node => node.type === 'station-delete');
    modal.props.persist(newer);
    assert.equal(modal.props.clearPending(saveKey), false);
    if (outcome === 'success') late.resolve({});
    else late.reject(new ApiError());
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(old.writes, writes);
    assert.equal(requests.length, 2);
    assert.deepEqual(JSON.parse(storage.get(storageKey)), newer);
    assert.equal(modal.props.clearPending(newer.key), true);
    assert.equal(storage.has(storageKey), false);
    next.unmount();
  });
}

test('mounted save also compares the stored request key before removing it', async () => {
  const storage = new Map();
  const late = Promise.withResolvers();
  const ui = await page(storage, async (_, method) => method === 'POST' ? late.promise : catalog);
  await beginSave(ui);
  assert.ok(storage.has(storageKey));
  storage.set(storageKey, JSON.stringify(newer));
  late.resolve({});
  await ui.flush();
  assert.deepEqual(JSON.parse(storage.get(storageKey)), newer);
  assert.doesNotMatch(ui.text(ui.render()), /已保存，目录已更新/);
  ui.unmount();
});

test('abandoning after a 503 lookup unlocks station actions without resending the deletion', async () => {
  const storage = new Map([[storageKey, JSON.stringify(newer)]]);
  const calls = [];
  const ui = await page(storage, async (path, method = 'GET') => {
    calls.push([path, method]);
    if (path === '/admin/catalog') return catalog;
    throw Object.assign(new ApiError(), { status: 503 });
  });
  const listActions = () => library(ui).busy;
  assert.deepEqual(listActions(), true);
  assert.match(ui.text(ui.render()), /上一笔站点删除结果尚未核对/);
  ui.button('核对删除结果').props.onClick();
  const modal = await componentHarness(src('pages/admin/StationDeleteModal.tsx'), {
    exportName: 'StationDeleteModal', ApiError, storage,
    props: ui.all().find(node => node.type === 'station-delete').props,
  });
  await modal.flush();
  const abandon = '放弃本次删除并解锁';
  assert.equal(modal.button(abandon).props.disabled, false);
  modal.button('核对删除结果').props.onClick();
  await modal.flush();
  assert.equal(modal.button(abandon).props.disabled, false);
  assert.equal(modal.button('用原请求重试'), undefined);
  assert.equal(storage.has(storageKey), true);
  assert.deepEqual(listActions(), true);
  modal.button(abandon).props.onClick();
  await ui.flush();
  assert.equal(storage.has(storageKey), false);
  assert.equal(ui.all().some(node => node.type === 'station-delete'), false);
  assert.equal(ui.button('核对删除结果'), undefined);
  assert.deepEqual(listActions(), false);
  const lookup = '/admin/catalog/results/new-delete?action=delete&kind=stations&target=s';
  assert.deepEqual(calls, [['/admin/catalog', 'GET'], [lookup, 'GET']]);
  modal.unmount();
  ui.unmount();
});

for (const entry of [newer, { key: 'save-trip', kind: 'trips', target: 'trip-1' }]) {
  test('banner abandons ' + (entry.action ?? 'save') + ' in one click, reloads and unlocks the list', async () => {
    const storage = new Map([[storageKey, JSON.stringify(entry)]]);
    const calls = [];
    const ui = await page(storage, async (path, method = 'GET') => {
      calls.push([path, method]);
      return calls.length === 1 ? catalog : { ...catalog, stations: [{ ...catalog.stations[0], name: '刷新后的站点' }] };
    });
    const disabled = () => library(ui).busy;
    assert.deepEqual(disabled(), true);
    const abandon = ui.button('放弃并解锁').props.onClick;
    abandon();
    assert.equal(storage.has(storageKey), false);
    await ui.flush();
    assert.deepEqual(disabled(), false);
    assert.equal(ui.button('放弃并解锁'), undefined);
    assert.equal(library(ui).stations[0].name, '刷新后的站点');
    storage.set(storageKey, JSON.stringify({ ...entry, key: 'another-request' }));
    abandon();
    await ui.flush();
    assert.equal(JSON.parse(storage.get(storageKey)).key, 'another-request');
    assert.deepEqual(calls, [['/admin/catalog', 'GET'], ['/admin/catalog', 'GET']]);
    ui.unmount();
  });
}

test('route badges distinguish disabled, paused, enabled before sales and open for sale', async () => {
  const routes = [
    { enabled: false, publicBookingEnabled: false },
    { enabled: true, salesPaused: true, publicBookingEnabled: false },
    { enabled: true, publicBookingEnabled: false },
    { enabled: true, publicBookingEnabled: true },
  ].map((flags, i) => ({ ...flags, id: String(i), name: '线路' + i, stationIds: [], version: 1 }));
  const ui = await page(new Map(), async () => ({ ...catalog, routes }), 'routes');
  const rows = ui.all().filter(node => node.props?.className?.split(' ').includes('route-card'));
  assert.deepEqual(rows.map(row => ui.text(row).match(/草稿|已下架|已上架/)[0]), ['草稿','已下架','已下架','已上架']);
  ui.unmount();
});

test('one-step station save shows validation in the editor and submits corrected coordinates once', async () => {
  const writes = [];
  const ui = await page(new Map(), async (path, method, body, key) => {
    if (method === 'POST') writes.push({ path, body, key });
    return catalog;
  });
  startEdit(ui);
  const latitude = () => ui.all().find(node => node.props.placeholder === '可选，-90 至 90');
  const submit = () => ui.all().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  latitude().props.onChange({ target: { value: '92' } });
  submit();
  await ui.flush();
  assert.equal(writes.length, 0);
  assert.match(ui.text(ui.all().find(node => node.type === 'modal')), /请同时填写有效的 GCJ-02 经纬度/);
  latitude().props.onChange({ target: { value: '' } });
  assert.equal(ui.button('保存').props.type, 'submit');
  submit();
  await ui.flush();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, '/admin/catalog/stations/s');
  assert.equal(writes[0].body.reason, '更新站点');
  assert.ok(writes[0].key);
  assert.equal(ui.all().some(node => node.type === 'modal'), false);
});

for (const kind of ['routes', 'trips']) {
  test(kind + ' quick toggle preserves catalog fields, uses the current version and refreshes', async () => {
    const route = { id: 'r', name: '测试线路', enabled: true, version: 3, salesPaused: true,
      stationIds: ['a', 'b'], intervalFares: [{ fromId: 'a', toId: 'b', fareFen: 1500 }], publicBookingEnabled: true };
    const stopTimes = route.stationIds.map((stationId, i) => ({ stationId,
      arrivalAt: '2026-12-21T0' + i + ':05:21Z', departureAt: '2026-12-21T0' + i + ':10:53Z' }));
    const trip = { id: 't', routeId: 'r', departureAt: stopTimes[0].departureAt, enabled: true, version: 3, stopTimes, capacity: 10, fareFen: 1500 };
    const data = { routes: [route], stations: route.stationIds.map(id => ({ id, name: id, enabled: true })),
      trips: [trip, { ...trip, id: 'suspended', suspension: { confirmedAt: '2026-12-01' } }] };
    const item = data[kind][0];
    let reads = 0;
    const writes = [];
    const ui = await page(new Map(), async (path, method, body, key) => {
      if (method === 'POST') {
        writes.push({ path, body, key });
        Object.assign(item, body.item);
        item.version++;
        return {};
      }
      reads++;
      return data;
    }, kind);
    if (kind === 'trips') {
      ui.all().find(n => n.type === 'service-calendar').props.onMonth(trip.departureAt.slice(0,7));
    }
    for (const [i, action] of (kind === 'routes' ? ['重新上架','下架'] : ['停售','恢复开售']).entries()) {
      if (kind === 'routes') {
        ui.button(action).props.onClick();
        ui.button(i ? '确认下架' : '确认上架').props.onClick();
      } else {
        ui.all().find(n => n.type === 'trip-list').props.manage(item);
        await ui.all().find(n => n.type === 'trip-manager').props.submit(
          { ...item, salesPaused: !i }, action);
      }
      await ui.flush();
      const { path, body, key } = writes[i];
      assert.equal(path, '/admin/catalog/' + kind + '/' + item.id);
      assert.ok(key);
      assert.equal(body.item.version, 3 + i);
      assert.equal(body.item.enabled, true);
      if (kind === 'routes') {
        assert.equal(body.item.salesPaused, action === '下架');
        assert.equal(body.item.publicBookingEnabled, action === '重新上架');
        assert.deepEqual(structuredClone(body.item.intervalFares), structuredClone(route.intervalFares));
      } else {
        assert.equal(body.item.salesPaused, action === '停售');
        assert.deepEqual(structuredClone(body.item.stopTimes), stopTimes);
      }
      assert.equal(reads, 2 + i);
    }
    assert.equal(writes.length, 2);
  });
}

test('408 retains catalog key and draft and exposes both recovery actions inside the editor', async () => {
  const storage = new Map();
  let sentKey;
  const ui = await page(storage, async (_, method, body, key) => {
    if (method === 'POST') { sentKey = key; throw Object.assign(new ApiError(), { status: 408 }); }
    return catalog;
  });
  startEdit(ui);
  const modal = () => ui.all().find(n => n.type === 'modal');
  ui.all(modal()).find(n => n.type === 'input' && n.props.value === '旧站').props.onChange({ target: { value: '草稿' } });
  ui.all().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  await ui.flush();
  assert.equal(JSON.parse(storage.get(storageKey)).key, sentKey);
  assert.ok(ui.all(modal()).some(n => n.props.value === '草稿'));
  const buttons = ui.all(modal()).filter(n => n.type === 'button');
  assert.ok(buttons.some(n => ui.text(n) === '查询原保存结果'));
  buttons.find(n => ui.text(n) === '放弃并解锁').props.onClick();
  await ui.flush();
  assert.equal(storage.has(storageKey), false);
  assert.ok(ui.all(modal()).some(n => n.props.value === '草稿'));
});
