import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogService } from '../apps/api/dist/catalog.service.js';

test('SQLite protects live dispatch, stale stop times, remaining orders and aftersales, keeps completed ticket history', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'longao-station-delete-'));
  const old = { ...process.env };
  Object.assign(process.env, { NODE_ENV: 'development', HOST: '127.0.0.1', DEMO_AUTH_ENABLED: 'true',
    CATALOG_SEED: 'false', CATALOG_DB_PATH: join(directory, 'test.sqlite') });
  const catalog = new CatalogService();
  try {
    const station = catalog.save('stations', undefined, { name: '测试始发站', enabled: true }, 'actor');
    let id = station.id;
    const command = { version: 1, reason: '清理旧站' };
    const key = 'station-delete-local-key';
    const del = () => catalog.deleteStation(id, command, 'actor', key);
    const sql = (q, ...args) => catalog.transaction(db => db.prepare(q).run(...args));
    const trip = { id: 't', routeId: 'r', enabled: true, stopTimes: [{ stationId: id, arrivalAt: 'invalid' }] };
    sql("INSERT INTO catalog_items(kind,id,body) VALUES('trips','t',?)", JSON.stringify(trip));
    assert.throws(del, /历史班次/);
    trip.stopTimes[0].arrivalAt = '2020-01-01T10:00:00Z';
    sql("UPDATE catalog_items SET body=? WHERE id='t'", JSON.stringify(trip));
    sql("INSERT INTO dispatch_plans VALUES('t','m','v','d','2020-01-01','2099-01-01','{}')");
    assert.throws(del, /历史班次/);
    sql("UPDATE dispatch_plans SET end_at='2020-01-01'");
    const order = { status: 'SUBMITTED', selection: { tripId: 't', from: { id, name: station.name } } };
    sql("INSERT INTO bus_orders VALUES('o','u','k','h',?,'2020')", JSON.stringify(order));
    assert.throws(del, /历史班次/);
    order.status = 'PAID';
    sql("UPDATE bus_orders SET body=?", JSON.stringify(order));
    sql("INSERT INTO bus_reservations VALUES('o','t','a','b',1,'HELD','2020','2020')");
    assert.throws(del, /历史班次/);
    sql("UPDATE bus_reservations SET state='SOLD'");
    sql("INSERT INTO bus_tickets VALUES('ticket','o','p','token','{}')");
    assert.throws(del, /历史班次/);
    sql("INSERT INTO bus_checkins VALUES('ticket','t','{}')");
    sql("INSERT INTO bus_refunds VALUES('f','o','u','k','h',?)", JSON.stringify({ state: 'PROCESSING' }));
    assert.throws(del, /历史班次/);
    sql('UPDATE bus_refunds SET body=?', JSON.stringify({ state: 'SUPERSEDED' }));
    assert.throws(del, /历史班次/);
    const unused = catalog.save('stations', undefined, { name: '未引用临时站', enabled: true }, 'actor');
    id = unused.id;
    const deleted = del();
    assert.equal(deleted.version, 2);
    const overview = catalog.overview();
    assert.equal(overview.archivedStationNames[id], unused.name);
    assert.ok(!overview.stations.some(s => s.id === id));
    assert.deepEqual(del(), deleted);
    assert.throws(() => catalog.deleteStation(id, command, 'actor', key + '2'), /已删除/);
    assert.throws(() => catalog.deleteStation(id, { ...command, reason: '不同请求' }, 'actor', key), /其他删除请求/);
    assert.throws(() => catalog.save('stations', id, { enabled: true, version: 2, name: station.name }, 'actor'), /已删除/);
    const replacement = catalog.save('stations', undefined, { enabled: false, name: unused.name }, 'actor');
    assert.notEqual(replacement.id, id);
    assert.throws(() => catalog.save('stations', undefined, { enabled: true, name: station.name }, 'actor'), /已存在/);
    assert.deepEqual(catalog.transaction(db => JSON.parse(db.prepare("SELECT body FROM bus_orders WHERE id='o'").get().body)), order);
  } finally {
    catalog.onModuleDestroy();
    for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key];
    Object.assign(process.env, old);
    await rm(directory, { recursive: true, force: true });
  }
});
