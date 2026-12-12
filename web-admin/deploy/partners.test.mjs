import assert from 'node:assert/strict';
import test from 'node:test';
import { componentHarness } from './helpers/component-harness.mjs';

const src = file => new URL('../src/pages/admin/' + file, import.meta.url);

test('partner lookup, scoped reconciliation, mismatched code and pending recovery', async () => {
  const storage = new Map([['partners.staff', JSON.stringify({ action: 'create', requestKey: 'unknown' })]]);
  const requests = [];
  const partners = ['a', 'b'].map((id, i) => ({
    name: '测试' + id, id, active: 1, scene: 'pa_' + id.repeat(22),
    rule_kind: 'pct', rule_value: 1000, kind: i ? '餐饮' : '酒店',
  }));
  const request = async (path, method, body) => {
    requests.push({ path, method, body });
    if (method === 'POST') return partners[0];
    return {
      partners, orders: [], totals: [], more: true, statuses: ['待结算'], matched: 0,
      partnerKinds: partners.map(p => p.kind), ruleKinds: { pct: '按比例' },
    };
  };
  const ui = await componentHarness(src('Partners.tsx'), {
    storage,
    auth: { me: { principal: { staffId: 'staff' } }, api: { request } },
    sources: { './use-pending-request': src('use-pending-request.ts') },
  });
  await ui.flush();
  assert.equal(ui.button('刷新'), undefined);
  assert.ok(ui.button('新增代理').props.disabled);
  ui.button('放弃并解锁').props.onClick();
  await ui.flush();
  assert.equal(storage.size, 0);
  assert.equal(requests.length, 2);
  assert.equal(requests.some(r => r.method === 'POST'), false);
  ui.all().find(n => n.type === 'input').props.onChange({ target: { value: partners[1].scene } });
  assert.ok(!ui.text(ui.all().find(n => n.type === 'table')).includes('测试a'));
  ui.button('下载专属码').props.onClick();
  await ui.flush();
  assert.equal(requests.at(-1).body.id, 'b');
  assert.equal(requests.at(-1).body.scene, partners[1].scene);
  assert.match(ui.text(ui.render()), /码与代理不一致/);
  ui.button('商家对账').props.onClick();
  await ui.flush();
  const base = '/admin/partners?partner=b&page=1';
  assert.equal(requests.at(-1).path, base);
  ui.button('下一页').props.onClick();
  await ui.flush();
  assert.match(requests.at(-1).path, /page=2$/);
  const field = label => ui.all().find(n => n.props?.['aria-label'] === label);
  field('佣金状态').props.onChange({ target: { value: '待结算' } });
  await ui.flush();
  const filtered = base + '&status=' + encodeURIComponent('待结算');
  assert.equal(requests.at(-1).path, filtered);
  assert.equal(field('佣金状态').props.value, '待结算');
  field('订单号').props.onChange({ target: { value: ' LA123 ' } });
  ui.all().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  await ui.flush();
  assert.equal(requests.at(-1).path, filtered + '&orderNo=LA123');
  ui.button('清空').props.onClick();
  await ui.flush();
  assert.equal(requests.at(-1).path, filtered);
});
