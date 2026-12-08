import assert from 'node:assert/strict';
import test from 'node:test';
import { businessPages, canOpenBusiness } from '../src/lib/longao-business.ts';

test('直通车入口跟随服务端会话，站点库没有独立菜单', () => {
  const me = { principal: { grants: [] }, shuttleMenu: [
    { key: 'routes', label: '线路管理', path: '/admin/routes' },
    { key: 'schedules', label: '班次管理', path: '/admin/schedules' },
    { key: 'batch-schedules', label: '批量排班', path: '/admin/batch-schedules' },
  ] };
  const pages = businessPages(me);
  const links = pages.filter(page => page.group === '旅游直通车');
  assert.deepEqual(links.map(({ key, label, path }) => ({ key, label, path })), me.shuttleMenu);
  assert.equal(pages.some(page => page.key === 'stations'), false);
  for (const { key } of links) {
    assert.equal(canOpenBusiness(me, key), true);
    assert.equal(canOpenBusiness({ ...me, shuttleMenu: [] }, key), false);
  }
  assert.equal(canOpenBusiness(me, 'stations'), false);
  assert.equal(canOpenBusiness(me, 'overview'), true);
  assert.equal(canOpenBusiness(me, 'orders'), false);
});
