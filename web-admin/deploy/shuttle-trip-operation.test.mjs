import { componentHarness } from './helpers/component-harness.mjs';
import * as operations from '../src/pages/admin/trip-operation.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { shiftedStops, tripSaleState } from '../src/pages/admin/trip-operation.ts';

test('quick dispatch preserves the schedule and validates the selected vehicle', async () => {
  const row = { ...trip, id: 'day', routeId: 'r', version: 7, capacity: 35, fareFen: 500 };
  const saved = [];
  const api = { request: async path => path === '/admin/fleet' ? { items: [
    { plate: '小车', seats: 30, enabled: true }, { plate: '大车', seats: 45, enabled: true },
    { plate: '维修', seats: 45, enabled: true, blocks: [{ startAt: row.departureAt, endAt: row.stopTimes[2].arrivalAt }] },
    { plate: '占用', seats: 40, enabled: true },
  ] } : { enabled: true, canManage: true, token: 'snapshot', drivers: [{ accountId: 'one', label: '甲司机' }] } };
  const props = { trip: row, quick: true, catalog: { routes: [{ id: 'r', name: '专线' }],
    trips: [row, { ...row, id: 'other', vehiclePlate: '占用' }] }, submit: (...args) => saved.push(args) };
  const ui = await componentHarness(new URL('../src/pages/admin/ShuttleTrips.tsx', import.meta.url), {
    props, auth: { api }, exportName: 'TripManager', modules: { './trip-operation': operations },
  });
  await ui.flush();
  assert.ok(ui.button('确认派车').props.disabled);
  assert.ok(ui.button('小车 · 30 座 · 座位不足').props.disabled);
  assert.ok(ui.button('维修 · 45 座 · 维护中').props.disabled);
  assert.ok(ui.button('占用 · 40 座 · 23:30 已排班').props.disabled);
  ui.button('甲司机').props.onClick();
  ui.button('大车 · 45 座').props.onClick();
  assert.equal(ui.button('确认派车').props.disabled, false);
  ui.button('确认派车').props.onClick();
  assert.equal(saved.length, 1);
  assert.equal(saved[0][0].vehiclePlate, '大车');
  assert.equal(saved[0][0].stopTimes, row.stopTimes);
  assert.equal(saved[0][0].version, 7);
  assert.equal(saved[0][2].driver, 'one');
  assert.equal(saved[0][2].token, 'snapshot');
});

const stop = (stationId, arrival, departure = arrival) => ({
  stationId, arrivalAt: arrival + '+08:00', departureAt: departure + '+08:00',
});
const trip = {
  enabled: true, departureAt: '2028-12-31T23:30:15+08:00', segments: [{ occupied: 1, remaining: 2 }],
  stopTimes: [
    stop('a', '2028-12-31T23:30:15'),
    stop('b', '2029-01-01T00:04:15', '2029-01-01T00:05:15'),
    stop('c', '2029-01-01T01:00:15'),
  ],
};
const route = { enabled: true };
test('list shortcuts target the selected trip and hide delete for occupied or historical trips', async () => {
  const row = { ...trip, id: 'bus', routeId: 'r', capacity: 3, hasOrders: false };
  const changes = [];
  const props = {
    catalog: { routes: [{ ...route, id: 'r', name: '测试线路' }] },
    trips: [row], stationName: id => id, changeSales: item => changes.push(item.id),
    remove: item => changes.push('remove-' + item.id),
  };
  const ui = await componentHarness(new URL('../src/pages/admin/ShuttleTrips.tsx', import.meta.url), {
    props, exportName: 'TripList', modules: { './trip-operation': operations },
  });
  const remove = () => ui.all().find(node => node.props?.title === '删除班次');
  assert.equal(remove(), undefined);
  ui.button('停售').props.onClick();
  row.salesPaused = true;
  ui.button('恢复开售').props.onClick();
  row.segments = [{ occupied: 0, remaining: 3 }];
  row.hasOrders = true;
  assert.equal(remove(), undefined);
  row.hasOrders = false;
  remove().props.onClick();
  assert.deepEqual(changes, ['bus', 'bus', 'remove-bus']);
});

test('legacy trip status follows the last boardable stop', () => {
  const now = Date.parse('2028-12-31T23:50:15+08:00');
  const state = (patch = {}, line = route) => tripSaleState({ ...trip, ...patch }, line, 10, now);
  assert.equal(state(), '可售');
  assert.equal(state({ segments: [{ remaining: 0 }] }), '已售罄');
  assert.equal(state({ salesPaused: true }), '已停售');
  assert.equal(state({}, { ...route, hiddenFromPublic: true }), '线路下架');
  assert.equal(state({ cancelledAt: new Date(now).toISOString() }), '已取消');
  assert.equal(tripSaleState(trip, route, 10, now + 5 * 60000), '已截售');
});

test('a full first segment leaves later priced departures available', () => {
  const line = { enabled: true, stationIds: ['a','b','c'], intervalFares: [
    {fromId:'a',toId:'c',fareFen:500}, {fromId:'b',toId:'c',fareFen:200},
  ] };
  const t = { ...trip, segments: [{remaining:0}, {remaining:1}] };
  const start = Date.parse(trip.stopTimes[0].departureAt);
  assert.equal(tripSaleState(t, line, 5, start), '可售');
  assert.equal(tripSaleState(t, line, 5, Date.parse(trip.stopTimes[1].departureAt) - 300000), '已截售');
  assert.equal(tripSaleState(t, {...line, intervalFares:line.intervalFares.slice(0,1)}, 5, start - 360000), '已售罄');
});

test('changing the origin time shifts each arrival and departure across year end and preserves dwell time', () => {
  assert.equal(shiftedStops(trip, '23:30'), trip.stopTimes);
  assert.deepEqual(shiftedStops(trip, '22:30'), [
    stop('a', '2028-12-31T22:30:15'),
    stop('b', '2028-12-31T23:04:15', '2028-12-31T23:05:15'),
    stop('c', '2029-01-01T00:00:15'),
  ]);
  assert.throws(() => shiftedStops(trip, '24:00'), /有效始发时刻/);
});
