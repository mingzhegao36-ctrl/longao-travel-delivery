import test from 'node:test';
import assert from 'node:assert/strict';
import { shiftedStops, tripSaleState } from '../src/pages/admin/trip-operation.ts';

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
test('whole-trip status follows the last boardable stop and the shared seat pool', () => {
  const now = Date.parse('2028-12-31T23:50:15+08:00');
  const state = (patch = {}, line = route) => tripSaleState({ ...trip, ...patch }, line, 10, now);
  assert.equal(state(), '可售');
  assert.equal(state({ segments: [{ remaining: 0 }] }), '已售罄');
  assert.equal(state({ salesPaused: true }), '已停售');
  assert.equal(state({}, { ...route, hiddenFromPublic: true }), '线路下架');
  assert.equal(state({ cancelledAt: new Date(now).toISOString() }), '已取消');
  assert.equal(tripSaleState(trip, route, 10, now + 5 * 60000), '已截售');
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
