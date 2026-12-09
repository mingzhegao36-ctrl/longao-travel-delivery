import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

test('聊天卡片与朋友圈使用公开首页和随包封面', () => {
  const entry = new URL('../dist/pages/home/index.js', import.meta.url);
  let home;
  vm.runInNewContext(readFileSync(entry, 'utf8'), {
    exports: {},
    require: createRequire(entry),
    Page: definition => { home = definition; },
  });
  const title = '龙奥出行 · 旅游直通车';
  const chat = home.onShareAppMessage();
  const timeline = home.onShareTimeline();
  assert.deepEqual({ ...chat }, { title, path: '/pages/home/index', imageUrl: '/assets/home/service-bus-snow.jpg' });
  assert.deepEqual({ ...timeline }, { title, query: '', imageUrl: '/assets/brand/longao-logo.png' });
  for (const { imageUrl } of [chat, timeline]) {
    assert.ok(existsSync(new URL('../dist' + imageUrl, import.meta.url)));
  }
});
