import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as jsx from 'react/jsx-runtime';
import { longaoApi } from '../src/lib/longao-api.ts';
import { chinaTime } from '../src/lib/longao/types.ts';
import { componentHarness } from './helpers/component-harness.mjs';

const file = 'src/components/CheckinRehearsalPanel.tsx';
const defaults = {
  tripId: 'trip-a', csrf: 'test-csrf', assignedDriver: 'driver-a',
  stops: [{ id: 'first', name: '起点' }, { id: 'second', name: '第二站' }],
};
const ticket = {
  ticketId: 'TEST-example', fromName: '第二站', toName: '终点', notice: '测试核销单',
  departureAt: '2026-12-04T07:00:00Z', expiresAt: '2026-12-04T06:30:00Z',
  qr: { size: 3, data: [0, 1, 0, 0, 0, 1, 1, 0, 0] },
};
const generate = '生成 0 元模拟验票二维码';
const guidance = '请先在上方保存核销司机和允许核销的站点，再生成模拟验票码';
const modules = { '@/lib/longao-api': { longaoApi }, '@/lib/longao/types': { chinaTime } };

async function panel(overrides = {}) {
  const h = await componentHarness(file, {
    modules, props: { ...defaults, ...overrides },
    selectComponent: ({ CheckinRehearsalPanel }) => props => {
      const form = CheckinRehearsalPanel(props);
      return form.type(form.props);
    },
  });
  await h.flush();
  return h;
}

test('missing either saved assignment disables issuing and explains how to enable it', async () => {
  for (const props of [{ assignedDriver: '' }, { stops: [] }]) {
    const h = await panel(props);
    assert.ok(h.button(generate).props.disabled);
    assert.ok(h.text(h.render()).includes(guidance));
  }
});

test('issues through the gateway with saved station, reason, CSRF and idempotency key; paints the supplied matrix', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    return Response.json(ticket);
  });
  const h = await panel();
  const select = h.all().find(n => n.type === 'select');
  const input = h.all().find(n => n.type === 'input');
  assert.equal(select.props.value, 'first');
  assert.equal(input.props.value, '测试模拟验票演练');
  select.props.onChange({ target: { value: 'second' } });
  input.props.onChange({ target: { value: ' 自定义演练 ' } });
  await h.button(generate).props.onClick();
  const [{ url, options }] = calls;
  assert.equal(url, '/longao-api/admin/checkin-rehearsals');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers['X-CSRF-Token'], defaults.csrf);
  assert.equal(options.headers['Idempotency-Key'], 'fixture-request-key');
  assert.deepEqual(JSON.parse(options.body), { tripId: 'trip-a', stationId: 'second', reason: '自定义演练' });
  const svg = h.all().find(n => n.type === 'svg');
  assert.equal(svg.props['aria-label'], '0元模拟验票二维码');
  assert.equal(svg.props.role, 'img');
  assert.equal(svg.props.viewBox, '-4 -4 11 11');
  assert.equal(h.all(svg).find(n => n.type === 'rect').props.fill, 'white');
  const ink = h.all(svg).find(n => n.type === 'path');
  assert.equal(ink.props.fill, 'black');
  assert.equal(ink.props.d, 'M1 0h1v1h-1zM2 1h1v1h-1zM0 2h1v1h-1z');
  for (const text of [ticket.ticketId, ticket.notice, '第二站 → 终点', chinaTime(ticket.departureAt), chinaTime(ticket.expiresAt)]) {
    assert.ok(h.text(h.render()).includes(text));
  }
  await h.button('重新生成一张').props.onClick();
  assert.equal(calls.length, 2);
});

test('403 and 409 keep the server message and allow a corrected retry', async t => {
  const failures = [[403, '测试核销仅在指定测试云显式开启'], [409, '测试票也须选择北京时间当天尚未发车的班次']];
  const responses = failures.map(([status, message]) => Response.json({ message }, { status }));
  t.mock.method(globalThis, 'fetch', async () => responses.shift() ?? Response.json(ticket));
  const h = await panel();
  for (const [, message] of failures) {
    await h.button(generate).props.onClick();
    assert.equal(h.text(h.all().find(n => n.props.role === 'alert')), message);
    assert.equal(h.button(generate).props.disabled, false);
  }
  await h.button(generate).props.onClick();
  assert.ok(h.button('重新生成一张'));
});

test('changing trip replaces the issuing form and an unmounted form ignores late results', async t => {
  const scope = await componentHarness(file, {
    modules: { ...modules, 'react/jsx-runtime': jsx }, props: { ...defaults }, exportName: 'CheckinRehearsalPanel',
  });
  const before = scope.render().key;
  scope.context.props.tripId = 'trip-b';
  assert.notEqual(scope.render().key, before);
  let resolve;
  t.mock.method(globalThis, 'fetch', () => new Promise(done => { resolve = done; }));
  const h = await panel();
  const issuing = h.button(generate).props.onClick();
  assert.ok(h.button('正在生成…').props.disabled);
  h.unmount();
  const writes = h.writes;
  resolve(Response.json(ticket));
  await issuing;
  assert.equal(h.writes, writes);
});

test('driver dialog saves the assignment without offering rehearsal tickets', async () => {
  const calls = [];
  const h = await componentHarness('src/components/LongaoTripDriver.tsx', {
    props: defaults, exportName: 'LongaoTripDriver',
    modules: {
      '@/lib/longao-api': { longaoApi: async (...args) => {
        calls.push(args);
        return {
          token: 'board-token', canManage: true, drivers: [], assignedDriver: 'saved-driver',
          assignedStations: ['second'], stops: defaults.stops,
        };
      } },
    },
  });
  await h.flush();
  assert.ok(!h.button(generate));
  assert.equal(h.all().find(n => n.type === 'select').props.value, 'saved-driver');
  h.all().find(n => n.props['aria-label'] === '授权原因').props.onChange({ target: { value: '安排核销' } });
  assert.equal(h.button('保存核销权限').props.disabled, false);
  await h.all().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['admin/trip-checkin/trip-a'],
    ['admin/trip-checkin/trip-a', {
      token: 'board-token', driverAccountId: 'saved-driver', stationIds: ['second'], reason: '安排核销',
    }, defaults.csrf, 'fixture-request-key'],
  ]);
});

test('disabled checkin shows the API issue; only a first assignment selects all stations', async () => {
  for (const assignedDriver of [null, 'existing-driver', '']) {
    const board = assignedDriver === null ? { enabled: false, issue: '核销尚未开启' }
      : { enabled: true, canManage: true, assignedDriver, assignedStations: [], stops: defaults.stops, drivers: [] };
    const ui = await componentHarness('src/components/LongaoTripDriver.tsx', {
      props: defaults, exportName: 'LongaoTripDriver',
      modules: { '@/lib/longao-api': { longaoApi: async () => board } },
    });
    await ui.flush();
    if (!board.enabled) {
      assert.ok(ui.text(ui.render()).includes(board.issue));
      assert.ok(!ui.all().some(n => n.type === 'form'));
    } else {
      assert.deepEqual(ui.all().filter(n => n.props.type === 'checkbox').map(n => n.props.checked),
        assignedDriver ? [false, false] : [true, true]);
    }
  }
});

test('driver reload after conflict uses the refreshed token and existing station grant', async () => {
  let reads = 0;
  const tokens = [];
  const h = await componentHarness('src/components/LongaoTripDriver.tsx', {
    props: defaults, exportName: 'LongaoTripDriver',
    modules: { '@/lib/longao-api': { longaoApi: async (_, body) => {
      if (body) {
        tokens.push(body.token);
        if (tokens.length === 1) throw Error('授权已变化');
        return {};
      }
      reads++;
      return { enabled: true, canManage: true, drivers: [], assignedDriver: 'driver', assignedStations: [reads === 1 ? 'first' : 'second'],
        token: String(reads), stops: defaults.stops };
    } } },
  });
  await h.flush();
  const save = () => h.all().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  await save();
  assert.match(h.text(h.render()), /授权已变化/);
  h.button('重新加载授权').props.onClick();
  await h.flush();
  assert.deepEqual(h.all().filter(n => n.props.type === 'checkbox').map(n => n.props.checked), [false, true]);
  await save();
  assert.deepEqual(tokens, ['1', '2']);
});
