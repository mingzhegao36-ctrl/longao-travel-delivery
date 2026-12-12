import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

test('app keeps only the last scan in memory and clears malformed and natural entries', async () => {
  const require = createRequire(import.meta.url);
  const source = require('../dist/utils/partner.js');
  const calls = [];
  let app;
  const session = {
    ensureSilentWechatLogin: async () => {},
    token: () => 'test',
    request: async (path, method, body) => calls.push(body.scene),
  };
  vm.runInNewContext(readFileSync('dist/app.js', 'utf8'), {
    App(value) { app = value; },
    require: path => path.endsWith('partner') ? source : session,
    exports: {},
  });
  app.onLaunch();
  const first = 'pa_' + 'a'.repeat(22);
  const second = 'pa_' + 'b'.repeat(22);
  for (const scene of [first, first, second]) {
    app.onShow({ scene: 1047, query: { scene: scene.replace('_', '%5F') } });
    assert.deepEqual(source.partnerSource(), { partnerScene: scene });
  }
  app.onShow({ scene: 1047, query: { scene: '%' } });
  assert.deepEqual(source.partnerSource(), {});
  app.onShow({ scene: 1047, query: { scene: first } });
  app.onShow({ scene: 1001, query: {} });
  assert.deepEqual(source.partnerSource(), {});
  await Promise.resolve();
  assert.deepEqual(calls, [first, first, second, first]);
});

test('a retry keeps its initial source, even across restarts, without binding new bookings', () => {
  const source = createRequire(import.meta.url)('../dist/utils/partner.js');
  const a = 'pa_' + 'a'.repeat(22);
  const b = 'pa_' + 'b'.repeat(22);
  source.enterPartner({ query: { scene: a } });
  const pending = { requestKey: 'original', ...source.partnerSource(null, 'original') };
  source.enterPartner({ query: { scene: b } });
  assert.deepEqual(source.partnerSource(pending, 'original'), { partnerScene: a });
  assert.deepEqual(source.partnerSource({ requestKey: 'natural' }, 'natural'), {});
  assert.deepEqual(source.partnerSource({ ...pending, partnerScene: 'bad' }, 'original'), {});
  assert.deepEqual(source.partnerSource(pending, 'new'), { partnerScene: b });
  source.enterPartner({ scene: 1001 });
  assert.deepEqual(source.partnerSource(pending, 'original'), { partnerScene: a });
  assert.deepEqual(source.partnerSource(pending, 'new'), {});
});
