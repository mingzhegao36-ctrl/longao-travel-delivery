import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const exports = {};
vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/lib/longao/catalog-form.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports });

test('station form saves and redisplays optional GCJ-02 coordinates, including zero', () => {
  const station = { id: 's', name: 'station', enabled: true, version: 2, address: '', guidance: '', latitude: 0, longitude: 126.123456 };
  const form = exports.editCatalog(station);
  assert.equal(form.latitude, '0');
  assert.equal(form.longitude, '126.123456');
  const payload = exports.catalogPayload('stations', form, { stations: [], routes: [], trips: [] });
  assert.equal(payload.latitude, 0);
  assert.equal(payload.longitude, 126.123456);
  assert.equal(payload.version, 2);
  form.latitude = '';
  form.longitude = '';
  assert.equal(exports.catalogPayload('stations', form, {}).latitude, undefined);
});

test('station form blocks partial, out of bounds and excess precision coordinates before submit', () => {
  for (const [latitude, longitude] of [['', '1'], ['1', ''], ['91', '0'], ['0', '-181'],
    ['1.0000001', '2'], ['NaN', '2'], ['1e2', '2']]) {
    assert.throws(() => exports.coordinatePayload(latitude, longitude), /GCJ-02/);
  }
  const view = readFileSync(new URL('../src/pages/admin/LongaoCatalog.tsx', import.meta.url), 'utf8');
  assert.match(view, /纬度（GCJ-02）/);
  assert.match(view, /经度（GCJ-02）/);
});

test('trip edits preserve original seconds and endpoint dwell; validate chronology across midnight', () => {
  const route = { id: 'r', stationIds: ['a', 'b', 'c'], intervalFares: [] };
  const stopTimes = [
    ['a', '08T23:42:11', '08T23:45:10'], ['b', '09T00:10:22', '09T00:15:30'], ['c', '09T02:00:40', '09T02:09:18'],
  ].map(([stationId, a, d]) => ({ stationId, arrivalAt: '2026-12-' + a + '+08:00', departureAt: '2026-12-' + d + '+08:00' }));
  const catalog = { routes: [route] };
  const form = exports.editCatalog({ id: 't', routeId: 'r', fareFen: 1000, stopTimes }, catalog);
  const result = () => structuredClone(exports.catalogPayload('trips', form, catalog).stopTimes);
  assert.deepEqual(result(), stopTimes);
  form.times[1].departureAt = '2026-12-09T00:16';
  assert.deepEqual(result(), [stopTimes[0], { ...stopTimes[1], departureAt: '2026-12-09T00:16:00+08:00' }, stopTimes[2]]);
  form.times[1].departureAt = '2026-12-09T00:10';
  assert.throws(result, /到站不能晚于/);
  form.times[1].arrivalAt = '2026-12-08T23:45';
  assert.throws(result, /下一站到达须晚于/);
});

test('new trip rejects normalized calendar dates and accepts a leap-day overnight schedule', () => {
  const route = { id: 'r', stationIds: ['a', 'b'], intervalFares: [] };
  const form = exports.blankCatalogForm();
  form.routeId = route.id;
  form.times = ['2028-02-29T23:59', '2028-03-01T00:01'].map((time, i) => ({
    stationId: route.stationIds[i], arrivalAt: time, departureAt: time,
  }));
  const payload = () => exports.catalogPayload('trips', form, { routes: [route] });
  assert.equal(payload().stopTimes[0].departureAt, '2028-02-29T23:59:00+08:00');
  form.times[0].departureAt = '2027-02-29T23:59';
  assert.throws(payload, /有效的北京时间/);
});
