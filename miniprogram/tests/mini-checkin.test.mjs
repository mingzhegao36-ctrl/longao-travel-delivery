import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
class ApiError extends Error {
  constructor(m, status) {
    super(m);
    this.status = status;
  }
}
function page(session = {}) {
  let def;
  let keySequence = 0;
  const stored = new Map(), ctx = {
    scan: null, scanCount: 0, scrolledTo: ''
  };
  const busOrders = {
    chinaTime: value => value,
    newRequestKey: () => 'checkin_fixture_key_' + (++keySequence),
  };
  const helpers = {};
  vm.runInNewContext(readFileSync(new URL('../dist/utils/checkin.js', import.meta.url), 'utf8'), {
    exports: helpers, require: path => path.endsWith('session') ? session : busOrders,
  });
  const model = {};
  vm.runInNewContext(readFileSync(new URL('../dist/utils/checkin-model.js', import.meta.url), 'utf8'), {
    exports: model, require: path => path.endsWith('checkin') ? helpers : busOrders,
  });
  vm.runInNewContext(readFileSync(new URL('../dist/pages/checkin/index.js', import.meta.url), 'utf8'), {
    exports: {},
    Page: value => def = value,
    wx: {
      getStorageSync: key => stored.get(key),
      setStorageSync: (key, value) => stored.set(key, structuredClone(value)),
      removeStorageSync: key => stored.delete(key),
      scanCode: options => {
        ctx.scan = options;
        ctx.scanCount++;
      },
      pageScrollTo: options => { ctx.scrolledTo = options.selector; },
    },
    require: path => path.endsWith('checkin-model') ? model : path.endsWith('bus-orders') ? busOrders : path.endsWith('checkin') ? helpers : {
      message: error => error.message, localPreview: () => true, token: () => 'token-a', ApiError, ...session,
    },
  });
  return {
    ...def, ctx, stored, data: structuredClone(def.data), setData(value) {
      Object.assign(this.data, value);
    }
  };
}
const trip = () => ({
  id: 'trip', planVersion: 3, routeName: '虚构', stops: [{
      stationId: 's', name: '虚构站', departureAt: '2026-11-12T10:00:00+08:00'
    }], canCheckIn: true, grants: []
});
const board = () => ({
  actorId: 'driver', role: 'DRIVER', manage: false, trips: [trip()], people: []
});
const preview = () => ({
  ticketId: 'ticket', grantVersion: 4, planVersion: 3, departureAt: '2026-11-12T10:00:00+08:00'
});
const tick = () => new Promise(r => setImmediate(r));

function ready(p) {
  p.setData({
    board: board(), trip: trip(), preview: preview()
  });
  p.code = 'secret-ticket-code';
}

test('待查票须由司机显式选择核对结果，拒绝登记后保留未核销反馈', async () => {
  for (const decision of ['MATCH', 'MISMATCH']) {
    const calls = [];
    const p = page({
      localPreview: () => false,
      request: async (path, method, data) => {
        if (path === '/checkin') return { ...board(), trips: [{ ...trip(), manualCount: 0 }] };
        calls.push(data);
        return { ticketId: 'synthetic', manualDecision: data.manualDecision,
          mode: 'CLOUD_MYSQL', checkedAt: '2026-12-08T02:00:00Z' };
      },
    });
    ready(p);
    p.data.preview.manualIdentityRequired = true;
    await p.confirm();
    assert.equal(calls.length, 0);
    await p.confirm({ currentTarget: { dataset: { decision } } });
    assert.equal(calls[0].manualDecision, decision);
    assert.equal(p.data.receipt.manualDecision, decision);
    assert.equal(p.data.preview, null);
  }
});

test('待查人数随核销回执从两人到零，拒绝和重复扫码保留原数', async () => {
  let count = 2;
  let reads = 0;
  const checked = new Set();
  const p = page({ request: async (path, method, data) => {
    if (path === '/checkin') {
      reads++;
      return { ...board(), trips: [{ ...trip(), manualCount: count }] };
    }
    if (path.endsWith('/inspect')) {
      if (checked.has(data.code)) throw new ApiError('该票已核销，请核对原记录', 409);
      return { ...preview(), manualIdentityRequired: true };
    }
    assert.ok(path.endsWith('/confirm'));
    if (data.manualDecision === 'MATCH') {
      checked.add(data.code);
      count--;
    }
    return { ticketId: 'ticket', manualDecision: data.manualDecision };
  } });
  ready(p);
  p.data.trip.manualCount = 2;
  p.data.board.trips[0].manualCount = 2;
  p.data.board.trips.push({ ...trip(), id: 'other', manualCount: 8 });
  const verifyCount = expected => {
    assert.equal(p.data.trip.manualCount, expected);
    assert.equal(p.data.board.trips[0].manualCount, expected);
    assert.equal(p.data.board.trips[1].manualCount, 8);
  };
  async function decide(code, decision) {
    await p.inspect(code);
    await p.confirm({ currentTarget: { dataset: { decision } } });
    assert.equal(p.data.receipt.manualDecision, decision);
  }
  await decide('first', 'MISMATCH');
  verifyCount(2);
  assert.equal(reads, 0);
  await decide('first', 'MATCH');
  verifyCount(1);
  await p.inspect('first');
  assert.equal(p.data.alreadyCheckedIn, true);
  verifyCount(1);
  await decide('second', 'MATCH');
  verifyCount(0);
  assert.equal(reads, 2);
});

test('查回核销结果后按原班次更新人数，读取失败仍保留成功回执', async () => {
  for (const offline of [false, true]) {
    const p = page({ request: async path => {
      if (path.includes('/results/')) return { receipt: { ticketId: 'ticket', manualDecision: 'MATCH' } };
      assert.equal(path, '/checkin');
      if (offline) throw Error('读取超时');
      return { ...board(), trips: [{ ...trip(), manualCount: 0 }] };
    } });
    ready(p);
    p.data.pending = { tripId: 'trip', requestKey: 'original' };
    p.data.trip.manualCount = 1;
    await p.recover();
    assert.equal(p.data.receipt.manualDecision, 'MATCH');
    assert.equal(p.data.pending, null);
    assert.equal(p.data.error, '');
    assert.equal(p.data.trip.manualCountStale, offline);
    assert.equal(p.data.board.trips[0].manualCountStale, offline);
    if (!offline) assert.equal(p.data.trip.manualCount, 0);
  }
});
