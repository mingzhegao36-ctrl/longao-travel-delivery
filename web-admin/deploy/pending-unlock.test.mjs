import test from 'node:test';
import assert from 'node:assert/strict';
import { componentHarness } from './helpers/component-harness.mjs';

const source = name => new URL('../src/pages/admin/' + name, import.meta.url);
class ApiError extends Error {
  constructor(status) {
    super('请求失败 ' + status);
    this.status = status;
  }
}

async function mount(name, request, storage = new Map(), props = {}) {
  const ui = await componentHarness(source(name + '.tsx'), {
    modules: { '@/components/DepartureTimePicker': { default: 'time-picker' } },
    storage, props, ApiError, auth: { api: { request }, me: { principal: { staffId: 'staff' } } },
    sources: { './use-pending-request': source('use-pending-request.ts') },
  });
  await ui.flush();
  return ui;
}

const ticket = { id: 's1', subject: '测试工单', state: 'OPEN', version: 1, replies: [] };
const fieldset = ui => ui.all().find(node => node.type === 'fieldset');
const directory = { routes: [], trips: [], stations: [] };
const listCases = [
  { name: 'ManageFleet', storageKey: 'longao-fleet-pending:staff', pending: { key: 'vehicle-key' },
    responses: { '/admin/fleet': { items: [] } }, action: ui => ui.button('新增车辆') },
  { name: 'LongaoSchedule', storageKey: 'longao.web.schedule.staff', pending: { key: 'publish-key' },
    responses: { '/admin/catalog': directory, '/admin/fleet': { items: [] } }, action: fieldset },
  { name: 'LongaoContent', storageKey: 'longao.web.content.staff', pending: { requestKey: 'content-key' },
    responses: { '/admin/content': { content: [] } }, action: ui => ui.button('新增内容') },
  { name: 'LongaoSupport', storageKey: 'longao.web.support.staff', pending: { id: 's1', body: { requestKey: 'reply-key' } },
    responses: { '/admin/support?after=': { items: [ticket], next: '' } }, action: fieldset },
  { name: 'JourneyCare', storageKey: 'longao.web.care.staff', pending: { body: { requestKey: 'care-key' } },
    responses: { '/admin/bus-care': { records: [], candidates: [], canPropose: true } }, action: fieldset },
];

for (const { name, storageKey, pending, responses, action } of listCases) {
  test(name + ' restores actions and refreshes without replaying the abandoned request', async () => {
    const storage = new Map([[storageKey, JSON.stringify(pending)]]);
    const calls = [];
    const ui = await mount(name, async (path, method = 'GET') => {
      calls.push([path, method]);
      if (path === '/admin/support/s1') return ticket;
      return responses[path];
    }, storage);
    async function openTicket() {
      ui.button('查看与回复').props.onClick();
      await ui.flush();
    }
    if (name === 'LongaoSupport') await openTicket();
    assert.equal(action(ui).props.disabled, true);
    if (name === 'LongaoSupport') {
      ui.all().find(node => node.type === 'modal').props.close();
    }
    calls.length = 0;
    const unlock = ui.button('放弃并解锁');
    assert.equal(unlock.props.disabled, false);
    unlock.props.onClick();
    await ui.flush();
    assert.deepEqual(calls, Object.keys(responses).map(path => [path, 'GET']));
    assert.equal(storage.has(storageKey), false);
    assert.equal(ui.button('放弃并解锁'), undefined);
    if (name === 'LongaoSupport') await openTicket();
    assert.equal(action(ui).props.disabled, false);
    ui.unmount();
  });
}

for (const status of [408, 503]) test('publish ' + status + ' retains its key until explicitly unlocked', async () => {
  const storage = new Map();
  let publishes = 0;
  const ui = await mount('LongaoSchedule', async path => {
    if (path === '/admin/catalog') return { ...directory, routes: [{ id: 'r', enabled: true, available: true, stationIds: ['a', 'b'] }] };
    if (path === '/admin/fleet') return { items: [] };
    if (path.endsWith('/preview')) return { previewToken: 'old', createCount: 1, candidates: [] };
    assert.ok(path.endsWith('/publish'));
    publishes++;
    throw new ApiError(status);
  }, storage);
  ui.all().find(node => node.type === 'select').props.onChange({ target: { value: 'r' } });
  ui.all().find(n => n.type === 'time-picker').props.onChange(['08:00']);
  ui.all().find(n => n.type === 'service-calendar').props.onChange(['2096-02-29']);
  ui.button('2小时').props.onClick();
  ui.all().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  await ui.flush();
  ui.button('生成并开售 1 班').props.onClick();
  ui.button('确认开售').props.onClick();
  await ui.flush();
  assert.equal(JSON.parse(storage.get('longao.web.schedule.staff')).key, 'fixture-request-key');
  ui.button('放弃并解锁').props.onClick();
  await ui.flush();
  assert.equal(publishes, 1);
  assert.equal(storage.size, 0);
  assert.equal(ui.button('生成并开售 1 班'), undefined);
  assert.match(ui.text(ui.render()), /已解锁，可重新预览后发布/);
});

test('a late fleet lookup cannot replay a request abandoned after navigation', async () => {
  const key = 'longao-fleet-pending:staff';
  const storage = new Map([[key, JSON.stringify({ key: 'old' })]]);
  const late = Promise.withResolvers();
  const calls = [];
  const request = async (path, method = 'GET') => {
    calls.push([path, method]);
    return path.endsWith('/results/old') ? late.promise : { items: [] };
  };
  const old = await mount('ManageFleet', request, storage);
  old.button('核对并恢复原保存').props.onClick();
  assert.equal(old.button('放弃并解锁').props.disabled, true);
  old.unmount();
  const current = await mount('ManageFleet', request, storage);
  current.button('放弃并解锁').props.onClick();
  await current.flush();
  storage.set(key, JSON.stringify({ key: 'new' }));
  late.reject(new ApiError(404));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(JSON.parse(storage.get(key)).key, 'new');
  assert.ok(calls.every(([, method]) => method === 'GET'));
});

test('TripImpact abandons locally and reads the latest suspension decision and trip list', async () => {
  const storage = new Map([['longao.web.suspension.staff.trip', JSON.stringify({ key: 'suspend-key' })]]);
  const calls = [];
  let updates = 0;
  const ui = await mount('TripImpact', async (path, method = 'GET') => {
    calls.push([path, method]);
    if (path.includes('/impact')) return { checks: [] };
    return { decision: { reason: '天气原因', confirmedAt: '2026-12-01' } };
  }, storage, { trip: { id: 'trip', version: 1 }, updated: async () => { updates++; } });
  ui.button('放弃并解锁').props.onClick();
  await ui.flush();
  assert.deepEqual(calls, [['/admin/catalog/trips/trip/impact?version=1', 'GET'], ['/admin/trip-suspensions/trip', 'GET']]);
  assert.equal(storage.size, 0);
  assert.equal(updates, 1);
  assert.match(ui.text(ui.render()), /已停运：天气原因/);
});

for (const status of [400, 409, 408, 503, 0]) {
  test('sale rules preserve edits and apply the recovery policy for status ' + status, async () => {
    let reads = 0;
    const posts = [];
    const settings = { presaleDays: 5, cutoffMinutes: 30, batchLimit: 100, version: 1 };
    const ui = await mount('LongaoRules', async (path, method = 'GET', body) => {
      if (method === 'GET') {
        assert.equal(path, '/admin/catalog');
        return { saleSettings: { ...settings, version: ++reads } };
      }
      assert.equal(path, '/admin/catalog/sale-settings');
      posts.push(body);
      if (posts.length === 1) throw new ApiError(status);
      return { ...body, version: body.version + 1 };
    });
    const days = () => ui.all().find(node => node.type === 'input');
    const save = () => ui.all().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
    days().props.onChange({ target: { value: '10' } });
    await save();
    assert.equal(days().props.value, 10);
    assert.equal(ui.button('保存规则').props.disabled, status !== 400);
    if (status === 400) {
      assert.match(ui.text(ui.render()), /请求失败 400/);
      days().props.onChange({ target: { value: '8' } });
      await save();
      assert.equal(reads, 1);
      assert.equal(posts[1].presaleDays, 8);
      assert.equal(posts[1].version, 1);
    } else {
      assert.match(ui.text(ui.render()), status === 409 ? /规则已被更新，请点重新载入获取最新版本/ : /保存结果尚未确定/);
      await save();
      assert.equal(posts.length, 1);
      ui.button('重新载入').props.onClick();
      await ui.flush();
      assert.equal(reads, 2);
      assert.equal(ui.button('保存规则').props.disabled, false);
      await save();
      assert.equal(posts[1].version, 2);
    }
    ui.unmount();
  });
}

test('fleet editor preserves the draft after 408 and retries the saved key inside the modal', async () => {
  const storage = new Map(), keys = [];
  const ui = await mount('ManageFleet', async (path, method, body, key) => {
    if (method === 'POST') {
      keys.push(key);
      if (keys.length === 1) throw new ApiError(408);
      return {};
    }
    if (path.includes('/results/')) throw new ApiError(404);
    return { items: [] };
  }, storage);
  ui.button('新增车辆').props.onClick();
  ui.all().find(n => n.type === 'input' && n.props.maxLength === 80).props.onChange({ target: { value: '演练车辆' } });
  ui.all().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  await ui.flush();
  const modal = ui.all().find(n => n.type === 'modal');
  const contents = ui.all(modal);
  assert.equal(JSON.parse(storage.get('longao-fleet-pending:staff')).key, keys[0]);
  assert.ok(contents.some(n => n.props.value === '演练车辆'));
  assert.ok(contents.some(n => n.type === 'button' && ui.text(n) === '放弃并解锁'));
  contents.find(n => n.type === 'button' && ui.text(n) === '核对并恢复原保存').props.onClick();
  await ui.flush();
  assert.deepEqual(keys, [keys[0], keys[0]]);
  assert.equal(storage.size, 0);
});

test('suspension recovery keeps the original key when a replay receives HTTP 408', async () => {
  const storageKey = 'longao.web.suspension.staff.trip';
  const entry = { key: 'original-key', previewToken: 'original-preview', reason: '天气' };
  const storage = new Map([[storageKey, JSON.stringify(entry)]]);
  const keys = [];
  const ui = await mount('TripImpact', async (path, method, body, key) => {
    if (path.includes('/impact')) return { checks: [] };
    if (method === 'POST') { keys.push(key); throw new ApiError(408); }
    return { decision: null };
  }, storage, { trip: { id: 'trip', version: 1 }, updated: async () => {} });
  for (let i = 0; i < 2; i++) {
    ui.button('核对原停运结果').props.onClick();
    await ui.flush();
    assert.deepEqual(JSON.parse(storage.get(storageKey)), entry);
  }
  assert.deepEqual(keys, [entry.key, entry.key]);
});
