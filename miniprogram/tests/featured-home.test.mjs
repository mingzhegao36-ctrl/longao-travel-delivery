import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { featuredHomeCards } = require('../dist/utils/home.js');

test('清空手选时忽略旧版接口的自动推荐', () => {
  const settings = { featuredRouteIds: [], recommendedRouteIds: ['other'] };
  assert.deepEqual(featuredHomeCards(settings, undefined, false), []);
});

test('卡片按手选顺序使用首页接口的最近可售日期', () => {
  const settings = {
    featuredRouteIds: ['b', 'a'],
    recommendedRouteIds: ['b', 'a'],
    recommendedRoutes: [
      { id: 'a', name: '甲线', nextDate: '2030-02-02' },
      { id: 'b', name: '乙线', nextDate: '2030-02-03' },
    ],
  };
  const cards = featuredHomeCards(settings, undefined, false);
  assert.deepEqual(cards.map(({ id, nextDate }) => [id, nextDate]), [
    ['b', '2030-02-03'],
    ['a', '2030-02-02'],
  ]);
  assert.equal(cards[0].entry, '/pages/bus-stations/index?id=b');
});

test('已选线路失效时不使用其他线路补位', () => {
  const settings = {
    featuredRouteIds: ['unavailable'],
    recommendedRouteIds: [],
    recommendedRoutes: [{ id: 'other', name: '其他线路', nextDate: '2030-02-02' }],
  };
  assert.deepEqual(featuredHomeCards(settings, undefined, false), []);
});
