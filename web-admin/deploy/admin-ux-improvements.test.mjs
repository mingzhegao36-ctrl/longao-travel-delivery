import test from 'node:test';
import assert from 'node:assert/strict';
import { componentHarness } from './helpers/component-harness.mjs';
import { orderEventLabel } from '../src/lib/longao/types.ts';

const src = file => new URL('../src/' + file, import.meta.url);
async function page(name, request, query = '') {
  const ui = await componentHarness(src('pages/admin/' + name + '.tsx'), {
    query, auth: { api: { request }, me: { principal: { staffId: 'operator' } } },
    sources: { './use-pending-request': src('pages/admin/use-pending-request.ts') },
    modules: { '@/components/DepartureTimePicker': { default: 'time-picker' }, '@/lib/longao/types': { chinaTime: String, money: String, status: String, orderEventLabel } },
  });
  await ui.flush();
  return ui;
}

test('schedule restores travel and dwell time, caps the day and previews the first valid departure', async () => {
  const route = { id: 'r', enabled: true, stationIds: ['a', 'b', 'c'] };
  const stopTimes = [['a', '08:00', '08:00'], ['b', '09:30', '09:45'], ['c', '13:00', '13:00']]
    .map(([stationId, arrival, departure]) => ({ stationId, arrivalAt: '2026-01-01T' + arrival + 'Z', departureAt: '2026-01-01T' + departure + 'Z' }));
  let submitted;
  const ui = await page('LongaoSchedule', async (path, method, body) => {
    if (path.endsWith('/preview')) { submitted = body; return { previewToken: 'batch', createCount: 2, candidates: [] }; }
    if (path === '/admin/fleet') return { items: [{ plate: 'A', enabled: true, seats: 48 }] };
    return { routes: [route], stations: route.stationIds.map(id => ({ id, name: id, enabled: true })), trips: ['00:30', '08:00', '08:00'].map(time => ({
      routeId: 'r', stopTimes, enabled: true, capacity: 40, vehiclePlate: 'A', departureAt: '2026-01-01T' + time + 'Z',
    })) };
  });
  const edit = (node, value) => node.props.onChange({ target: { value } });
  const reason = () => ui.all().find(n => n.type === 'input' && n.props.maxLength === 200);
  assert.equal(reason().props.value, '日常批量排班');
  edit(reason(), '节假日加班');
  edit(ui.all().find(n => n.type === 'select'), 'r');
  assert.equal(reason().props.value, '节假日加班');
  const numbers = () => ui.all().filter(n => n.type === 'input' && n.props.type === 'number').slice(1);
  assert.deepEqual(numbers().map(n => n.props.value), [1, 30, 15, 5, 0]);
  assert.equal(ui.button('未来 7 天').props['aria-pressed'], true);
  ui.button('未来 21 天（满预售期）').props.onClick();
  assert.equal(ui.button('未来 21 天（满预售期）').props['aria-pressed'], true);
  const picker = () => ui.all().find(n => n.type === 'time-picker').props;
  assert.deepEqual(Array.from(picker().times), ['08:30', '16:00']);
  picker().onChange(['21:10']);
  assert.ok(ui.text(ui.render()).includes('示例：21:10 a发车 → 次日 02:10 到达c'));
  picker().onChange(['08:00', '21:10']);
  assert.ok(ui.text(ui.render()).includes('示例：08:00 a发车 → 13:00 到达c'));
  edit(numbers()[4], '30');
  edit(numbers()[3], '24');
  edit(numbers()[1], '59');
  edit(numbers()[0], '23');
  assert.deepEqual(numbers().map(n => n.props.value), [23, 59, 1, 24, 0]);
  assert.equal(numbers()[4].props.max, 0);
  ui.all().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  await ui.flush();
  assert.equal(submitted, undefined);
  assert.match(ui.text(ui.render()), /下一站到达须晚于上一站发车/);
  edit(numbers()[2], '0');
  ui.all().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  await ui.flush();
  assert.deepEqual(Array.from(submitted.departures), ['08:00', '21:10']);
  assert.equal(submitted.capacity, 40);
  assert.equal(submitted.vehiclePlate, 'A');
  edit(reason(), '旅游旺季');
  assert.ok(ui.button('确认发布这 2 个班次'));
  picker().onChange(['21:10']);
  assert.equal(ui.button('确认发布这 2 个班次'), undefined);
  assert.deepEqual(Array.from(submitted.stopOffsets, s => [s.stationId, s.arrivalMinutes, s.departureMinutes]),
    [['a', 0, 0], ['b', 1439, 1439], ['c', 1440, 1440]]);
});

test('fleet reasons are editable and reset for the operation being opened', async () => {
  const vehicle = { id: 'v', plate: 'TEST', name: '测试车辆', seats: 20, mileage: 0, blocks: [], version: 1 };
  const ui = await page('ManageFleet', async () => ({ items: [vehicle] }));
  const reason = () => ui.all().find(n => n.type === 'input' && n.props.maxLength === 200);
  ui.button('新增车辆').props.onClick();
  assert.equal(reason().props.value, '新增车辆档案');
  reason().props.onChange({ target: { value: '新车到库' } });
  assert.equal(reason().props.value, '新车到库');
  ui.all().find(n => n.type === 'modal').props.close();
  ui.button('维护').props.onClick();
  assert.equal(reason().props.value, '更新车辆资料');
});

test('order timeline renders the stored action as Chinese and passes through new codes', async () => {
  const events = ['SUBMITTED_AND_HELD', 'WECHAT_PAID_TICKETS_ISSUED', 'REFUND_APPROVE', 'CLOUD_TICKET_CHECKED_IN', 'NEXT_ACTION'];
  const order = { id: 'o', tickets: [], contact: {}, events: events.map(action => ({ action, created_at: '2026-12-01' })) };
  const ui = await page('LongaoOrders', async path => path === '/admin/orders/o' ? order : { items: [order] });
  ui.button('查看详情').props.onClick();
  await ui.flush();
  const timeline = ui.text(ui.all().find(n => n.type === 'details'));
  for (const label of ['创建订单并预留座位', '支付成功并出票', '退票审核通过', '核销验票', 'NEXT_ACTION']) {
    assert.ok(timeline.includes(label), label);
  }
  assert.ok(!timeline.includes('SUBMITTED_AND_HELD'));
  assert.equal(orderEventLabel('constructor'), 'constructor');
});

test('departure picker supports continuous selection, exact minutes and dismissal', async () => {
  const props = { times: [], onChange: times => { props.times = Array.from(times); } };
  const ui = await componentHarness(src('components/DepartureTimePicker.tsx'), { props });
  const handlers = new Map();
  const root = { ownerDocument: {
    addEventListener: (key, fn) => handlers.set(key, fn),
    removeEventListener: key => handlers.delete(key),
  } };
  const toggle = () => ui.all().find(n => n.props['aria-expanded'] !== undefined);
  ui.all().find(n => n.type === 'div' && n.props.ref).props.ref.current = root;
  const open = async () => { toggle().props.onClick(); await ui.flush(); };
  await open();
  const nodes = () => ui.all().filter(n => n.type === 'button' && /^\d\d:\d\d$/.test(ui.text(n)));
  assert.equal(nodes().length, 48);
  assert.equal(ui.text(nodes()[0]), '06:00');
  ui.button('08:00').props.onClick();
  ui.button('每 15 分钟').props.onClick();
  assert.equal(nodes().length, 96);
  ui.button('23:45').props.onClick();
  ui.button('08:00').props.onClick();
  const exact = () => ui.all().find(n => n.props.type === 'time');
  exact().props.onChange({ target: { value: '08:10' } });
  exact().props.onKeyDown({ key: 'Enter', preventDefault() {} });
  assert.deepEqual(props.times, ['08:10', '23:45']);
  assert.equal(exact().props.value, '');
  assert.ok(ui.button('清空'));
  ui.button('08:10 ×').props.onClick();
  assert.equal(ui.button('清空'), undefined);
  handlers.get('pointerdown')({ composedPath: () => [root] });
  assert.equal(toggle().props['aria-expanded'], true);
  handlers.get('pointerdown')({ composedPath: () => [] });
  await ui.flush();
  assert.equal(toggle().props['aria-expanded'], false);
  await open();
  handlers.get('keydown')({ key: 'Escape' });
  await ui.flush();
  assert.equal(toggle().props['aria-expanded'], false);
  await open();
  ui.button('完成').props.onClick();
  assert.equal(toggle().props['aria-expanded'], false);
});

test('schedule uses catalog limits for default dates, inclusive counts and preview requests', async () => {
  const route = { id: 'r', enabled: true, available: true, stationIds: ['a', 'b'] };
  let previews = 0;
  const ui = await page('LongaoSchedule', async path => {
    if (path === '/admin/fleet') return { items: [] };
    if (path.endsWith('/preview')) { previews++; return { candidates: [] }; }
    return { saleSettings: { presaleDays: 3, cutoffMinutes: 0, batchLimit: 3 }, routes: [route], stations: [], trips: [] };
  });
  ui.all().find(n => n.type === 'select').props.onChange({ target: { value: 'r' } });
  assert.equal(ui.button('未来 3 天（满预售期）').props['aria-pressed'], true);
  assert.equal(ui.button('未来 7 天'), undefined);
  const [start, end] = ui.all().filter(n => n.props.type === 'date');
  assert.equal(start.props.value, start.props.min);
  assert.equal(end.props.value, end.props.max);
  assert.equal(Date.parse(end.props.max) - Date.parse(start.props.min), 2 * 86400000);
  assert.match(ui.text(ui.render()), /提前 0 分钟停售/);
  ui.button('2小时').props.onClick();
  const times = values => ui.all().find(n => n.type === 'time-picker').props.onChange(values);
  const submit = () => ui.all().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  times(['08:00', '09:00']);
  assert.match(ui.text(ui.render()), /预计 6 班 \/ 上限 3 班/);
  assert.equal(ui.button('预览排班').props.disabled, true);
  submit();
  await ui.flush();
  assert.equal(previews, 0);
  times(['08:00']);
  assert.equal(ui.button('预览排班').props.disabled, false);
  submit();
  await ui.flush();
  assert.equal(previews, 1);
});

test('fleet failure still loads deep-linked route, rules and the latest strictly increasing schedule', async () => {
  const route = { id: 'r', enabled: true, stationIds: ['a', 'b', 'c'] };
  const trip = (day, middle) => ({
    routeId: 'r', enabled: true, capacity: 30, vehiclePlate: 'A', departureAt: day + 'T08:00:00+08:00',
    stopTimes: ['08:00', middle, '10:00'].map((t, i) => ({
      stationId: route.stationIds[i], arrivalAt: day + 'T' + t + ':00+08:00', departureAt: day + 'T' + t + ':00+08:00',
    })),
  });
  const ui = await page('LongaoSchedule', async path => {
    if (path === '/admin/fleet') throw Error('unavailable');
    return { routes: [route, { ...route, id: 'off', available: false }, { ...route, id: 'missing', stationIds: ['a', 'x'] }],
      stations: route.stationIds.map(id => ({ id, enabled: true })), saleSettings: { presaleDays: 2 },
      trips: [trip('2026-01-02', '08:00'), trip('2026-01-01', '09:00')] };
  }, 'routeId=r');
  const selects = ui.all().filter(n => n.type === 'select');
  assert.equal(selects[0].props.value, 'r');
  assert.deepEqual(ui.all(selects[0]).filter(n => n.type === 'option').map(n => n.props.value), ['', 'r']);
  assert.equal(selects[1].props.value, '');
  assert.match(ui.text(ui.render()), /车队读取失败/);
  assert.equal(ui.button('未来 2 天（满预售期）').props['aria-pressed'], true);
  const nums = ui.all().filter(n => n.props.type === 'number').map(n => n.props.value);
  assert.deepEqual(nums, [30, 1, 0, 0, 2, 0]);
});

test('unavailable deep link clears selection and lets the operator choose an available route', async () => {
  const ui = await page('LongaoSchedule', async path => path.endsWith('/fleet') ? { items: [] } : {
    routes: [{ id: 'old', available: false }, { id: 'good', available: true, stationIds: ['a','b'] }], trips: [], stations: [],
  }, 'routeId=old');
  const route = () => ui.all().find(n => n.type === 'select');
  assert.equal(route().props.value, '');
  assert.match(ui.text(ui.render()), /请重新选择可用线路/);
  route().props.onChange({ target: { value: 'good' } });
  assert.equal(route().props.value, 'good');
  assert.doesNotMatch(ui.text(ui.render()), /请重新选择可用线路/);
});

test('order list shows refund amount and distinguishes full, released, partial and unpaid refunds', async () => {
  const items = [[8000, 'RELEASED'], [500, 'RELEASED'], [3000, 'SOLD'], [0, 'SOLD'], [8000, 'SOLD']].map(([refundedFen, inventoryStatus], i) =>
    ({ id: String(i), orderNo: 'LA' + i, amountDueFen: 8000, refundedFen, inventoryStatus, status: 'PAID', paymentStatus: 'PAID' }));
  const ui = await page('LongaoOrders', async () => ({ items }));
  const rows = ui.all().filter(n => n.type === 'tr').map(n => ui.text(n));
  assert.equal(rows.length, 5);
  for (const i of [0, 1, 4]) assert.match(rows[i], /已全退/);
  assert.match(rows[2], /部分已退/);
  assert.match(rows[2], /已退 3000/); // Harness formats money as String.
  assert.doesNotMatch(rows[3], /已退|已全退/);
});
