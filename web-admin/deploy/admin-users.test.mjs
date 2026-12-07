import test from 'node:test';
import assert from 'node:assert/strict';
import { componentHarness } from './helpers/component-harness.mjs';

const page = name => new URL('../src/pages/admin/' + name + '.tsx', import.meta.url);
const pending = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const user = id => ({
  id, nickname: id, enabled: true, canToggleStatus: true, profileVersion: 1, roles: ['USER'],
  travellerCount: 1, paidFen: 1200, refundedFen: 0, orderCount: 2, hasBoundPhone: false,
});
const detail = id => ({
  user: user(id), stats: {}, orders: [], refunds: [], travellers: [], supportTickets: [],
});

const realTypes = { '@/lib/longao/types': new URL('../src/lib/longao/types.ts', import.meta.url) };
async function mountModal(context) {
  const users = await componentHarness(page('LongaoUsers'), {
    modules: { './UserDetailModal': { default: 'detail' } }, sources: realTypes,
    auth: { api: { request: async () => ({ items: [user(context.props.id)] }) } },
  });
  await users.flush();
  users.button('查看详情').props.onClick();
  const { renderSummary } = users.all().find(n => n.type === 'detail').props;
  users.unmount();
  return componentHarness(page('UserDetailModal'), { ...context, sources: realTypes, props: { ...context.props, renderSummary } });
}
const selectTab = (ui, label) => ui.button(label).props.onClick();
const reasonInput = ui => ui.all().find(n => typeof n.type === 'function' && n.props.change);

test('identity filters apply to searches and pagination and reset to all identities', async () => {
  const paths = [];
  const ui = await componentHarness(page('LongaoUsers'), {
    modules: { './UserDetailModal': { default: 'detail' } },
    auth: { api: { request: async path => {
      paths.push(path);
      return { items: [user('example')], nextCursor: path.includes('cursor=') ? null : 'more' };
    } } },
  });
  const roleSelect = () => ui.all().find(n => n.type === 'select' && ui.text(n).includes('全部身份'));
  await ui.flush();
  for (const role of ['DRIVER', 'PASSENGER']) {
    roleSelect().props.onChange({ target: { value: role } });
    ui.all().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
    await ui.flush();
    assert.equal(paths.at(-1), '/admin/users?role=' + role);
    ui.button('加载更多').props.onClick();
    await ui.flush();
    assert.equal(paths.at(-1), '/admin/users?role=' + role + '&cursor=more');
  }
  ui.button('重置').props.onClick();
  await ui.flush();
  assert.equal(paths.at(-1), '/admin/users?');
  assert.equal(roleSelect().props.value, '');
});

test('list and detail show the same identity badge beside the account and staff status', async () => {
  for (const [flag, roles, label] of [[true, ['USER', 'DRIVER'], '司机'], [false, ['USER', 'DRIVER'], '乘客'],
    [undefined, ['USER', 'DRIVER'], '司机'], [undefined, ['USER'], '乘客']]) {
    const d = detail('example');
    Object.assign(d.user, { roles, isDriver: flag, isStaffLinked: true, canToggleStatus: false });
    const ui = await componentHarness(page('LongaoUsers'), {
      modules: { './UserDetailModal': { default: 'detail' } },
      auth: { api: { request: async () => ({ items: [d.user] }) } },
    });
    await ui.flush();
    const row = ui.all().find(n => n.type === 'tr');
    const badges = tree => ui.all(tree).filter(n => n.type === 'span').map(n => ui.text(n));
    for (const value of [label, '正常', '内部员工']) assert.ok(badges(row).includes(value));
    ui.button('查看详情').props.onClick();
    const summary = ui.all().find(n => n.type === 'detail').props.renderSummary(d, () => {});
    for (const value of [label, '正常', '受保护员工']) assert.ok(badges(summary).includes(value));
    ui.unmount();
  }
});

test('a late user search cannot overwrite newer results and pagination retains active filters', async () => {
  const stale = pending();
  const calls = [];
  const context = { modules: { './UserDetailModal': { default: 'detail' } }, auth: { api: { request: path => {
    calls.push(path);
    if (calls.length === 1) return stale.promise;
    return Promise.resolve({ items: [user('selected')], nextCursor: path.includes('cursor=') ? null : 'next' });
  } } } };
  const ui = await componentHarness(page('LongaoUsers'), context);
  await ui.flush();
  ui.all().find(n => n.type === 'input').props.onChange({ target: { value: '杉' } });
  ui.all().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  await ui.flush();
  stale.resolve({ items: [user('stale')] });
  await ui.flush();
  assert.equal(ui.text(ui.render()).includes('stale'), false);
  ui.button('加载更多').props.onClick();
  await ui.flush();
  const query = new URLSearchParams(calls.at(-1).split('?')[1]);
  assert.equal(query.get('q'), '杉');
  assert.equal(query.get('cursor'), 'next');
});

test('account and passenger contacts display directly and copy the selected value without another request', async () => {
  const d = detail('direct');
  const account = '139' + '0'.repeat(7) + '1';
  const passenger = '138' + '0'.repeat(7) + '2';
  Object.assign(d.user, { nickname: '样例昵称', realName: '样例本人', phone: account, hasBoundPhone: true });
  d.travellers = [{ id: 'guest', isSelf: false, name: '样例同行人', phone: passenger, documentType: 'PASSPORT',
    documentNumberMasked: '****1234', identityState: 'UNVERIFIED', locked: false }];
  const copied = [];
  const calls = [];
  const ui = await mountModal({
    props: { id: 'direct', close() {}, changed() {} },
    navigator: { clipboard: { writeText: async value => { copied.push(value); } } },
    auth: { api: { request: async (path, method = 'GET') => { calls.push([path, method]); return d; } } },
  });
  await ui.flush();
  for (const value of [d.user.realName, d.user.nickname, account, d.travellers[0].name, passenger, '****1234']) {
    assert.ok(ui.text(ui.render()).includes(value));
  }
  ui.button('复制手机号').props.onClick();
  await ui.flush();
  assert.ok(ui.text(ui.render()).includes('已复制'));
  ui.all().find(n => n.props['aria-label'] === '复制乘车人手机号').props.onClick();
  await ui.flush();
  ui.button('复制 ID').props.onClick();
  await ui.flush();
  assert.deepEqual(copied, [account, passenger, d.user.id]);
  assert.deepEqual(calls, [['/admin/users/direct', 'GET']]);
});

test('closing the modal ignores an in-flight profile response and duplicate submissions', async () => {
  const pendingSave = pending();
  const d = detail('slow');
  let posts = 0;
  const ui = await mountModal({
    props: { id: 'slow', close() {}, changed() { assert.fail('closed modal'); } },
    auth: { api: { request: async (_, method) => {
      if (method !== 'POST') return d;
      posts++;
      return pendingSave.promise;
    } } },
  });
  await ui.flush();
  selectTab(ui, '资料与启停');
  reasonInput(ui).props.change('更新昵称');
  ui.all().find(n => n.props.maxLength === 32).props.onChange({ target: { value: '新昵称' } });
  const submit = ui.button('保存资料').props.onClick;
  submit();
  submit();
  assert.equal(posts, 1);
  ui.all().find(n => n.type === 'modal').props.close();
  ui.unmount();
  const writes = ui.writes;
  pendingSave.resolve(d);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.writes, writes);
});

test('protected users disable status action and a profile save sends version and refreshes the list', async () => {
  const posts = [];
  let changed = 0;
  const d = detail('linked');
  d.user.canToggleStatus = false;
  d.user.nickname = '李**';
  const ui = await mountModal({
    props: { id: 'linked', close() {}, changed() { changed++; } },
    auth: { api: { request: async (path, method, body) => {
      if (method === 'POST') posts.push({ path, body });
      return d;
    } } },
  });
  await ui.flush();
  const nickname = () => ui.all().find(n => n.type === 'input' && n.props.maxLength === 32).props;
  const changeReason = () => reasonInput(ui).props.change('用户申请修改');
  assert.ok(ui.text(ui.render()).includes('暂无退款记录'));
  assert.ok(ui.text(ui.render()).includes('暂无客服工单'));
  selectTab(ui, '资料与启停');
  assert.equal(nickname().value, '');
  assert.equal(nickname().placeholder, '留空表示不修改昵称');
  assert.equal(ui.button('保存资料').props.disabled, true);
  assert.equal(ui.button('停用账号').props.disabled, true);
  changeReason();
  nickname().onChange({ target: { value: '   ' } });
  assert.equal(ui.button('保存资料').props.disabled, true);
  ui.all().find(n => n.type === 'select').props.onChange({ target: { value: 'UNBIND' } });
  assert.equal(ui.button('保存资料').props.disabled, false);
  ui.button('保存资料').props.onClick();
  await ui.flush();
  assert.equal(posts[0].body.phoneAction, 'UNBIND');
  assert.equal(Object.hasOwn(posts[0].body, 'nickname'), false);
  changeReason();
  nickname().onChange({ target: { value: '  新昵称  ' } });
  assert.equal(ui.button('停用账号').props.disabled, true);
  ui.button('保存资料').props.onClick();
  await ui.flush();
  assert.deepEqual([posts[1].path, posts[1].body.version, posts[1].body.nickname], ['/admin/users/linked/profile', 1, '新昵称']);
  assert.equal(nickname().value, '');
  assert.equal(changed, 2);
});

test('loaded metrics follow pagination and reset discards both draft and applied filters', async () => {
  const paths = [];
  const phone = '137' + '0'.repeat(7) + '3';
  const first = { ...user('a'), hasBoundPhone: true, realName: '样例本人', phone };
  const second = { ...user('b'), enabled: false, paidFen: 3400 };
  const copied = [];
  const ui = await componentHarness(page('LongaoUsers'), {
    modules: { './UserDetailModal': { default: 'detail' } }, sources: realTypes,
    navigator: { clipboard: { writeText: async value => { copied.push(value); } } },
    auth: { api: { request: async path => {
      paths.push(path);
      return path.includes('cursor=') ? { items: [second] } : { items: [first], nextCursor: 'more' };
    } } },
  });
  await ui.flush();
  for (const text of [phone, first.realName]) assert.ok(ui.text(ui.render()).includes(text));
  ui.all().find(n => n.props['aria-label'] === '复制账号手机号').props.onClick();
  await ui.flush();
  assert.deepEqual(copied, [phone]);
  assert.ok(ui.text(ui.render()).includes('手机号已复制'));
  const metrics = () => ui.all().filter(n => n.type === 'dd').map(n => ui.text(n));
  assert.deepEqual(metrics(), ['1人', '1人', '1人', '¥12.00']);
  assert.equal(ui.button('重置').props.disabled, true);
  ui.button('加载更多').props.onClick();
  await ui.flush();
  assert.deepEqual(metrics(), ['2人', '1人', '1人', '¥46.00']);
  const input = () => ui.all().find(n => n.type === 'input').props;
  input().onChange({ target: { value: '甲' } });
  assert.equal(ui.button('重置').props.disabled, false);
  ui.all().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  await ui.flush();
  input().onChange({ target: { value: '乙' } });
  ui.button('重置').props.onClick();
  await ui.flush();
  assert.equal(paths.at(-1), '/admin/users?');
  assert.equal(input().value, '');
  assert.equal(ui.button('重置').props.disabled, true);
  assert.deepEqual(metrics(), ['1人', '1人', '1人', '¥12.00']);
});

test('two keyboard tabs keep the summary visible, translated ticket states and order/refund links', async () => {
  const d = detail('keyboard');
  d.stats.supportTicketCount = 3;
  d.supportTickets = ['OPEN', 'ANSWERED', 'CLOSED'].map(state => ({
    id: state, subject: '行程咨询', orderId: 'order-1', state, updatedAt: '2026-12-02T00:00:00Z',
  }));
  d.orders = [{ id: 'order-1', orderNo: '测试订单', status: 'PAID', paymentStatus: 'PAID', amountDueFen: 300 }];
  const ui = await mountModal({ props: { id: 'keyboard', close() {}, changed() {} }, auth: { api: { request: async () => d } } });
  await ui.flush();
  const labels = ['出行与售后', '资料与启停'];
  assert.deepEqual(ui.all().filter(n => n.props.role === 'tab').map(n => ui.text(n)), labels);
  for (const path of ['/admin/orders?id=order-1', '/admin/refunds?order=order-1']) {
    assert.ok(ui.all().some(n => n.props.to === path));
  }
  for (const word of ['待回复', '已回复', '已关闭']) assert.ok(ui.text(ui.render()).includes(word));
  const press = (from, key, to) => {
    let focused;
    const buttons = labels.map(label => ({ focus() { focused = label; } }));
    ui.button(from).props.onKeyDown({ key, preventDefault() {}, currentTarget: { parentElement: { querySelectorAll: () => buttons } } });
    assert.equal(focused, to);
    assert.equal(ui.button(to).props.tabIndex, 0);
    assert.equal(ui.button(to).props['aria-selected'], true);
    const panel = ui.all().find(n => n.props.role === 'tabpanel' && !n.props.hidden);
    assert.equal(panel.props.id, ui.button(to).props['aria-controls']);
    assert.ok(ui.button('复制 ID'));
  };
  press(labels[0], 'ArrowLeft', labels[1]);
  press(labels[1], 'Home', labels[0]);
  press(labels[0], 'End', labels[1]);
  press(labels[1], 'ArrowRight', labels[0]);
});

test('linked order UUID initializes the order search while manual edits remain usable', async () => {
  const paths = [];
  const context = { query: 'id=linked', auth: { api: { request: async path => {
    paths.push(path);
    return { items: [] };
  } } } };
  const ui = await componentHarness(page('LongaoOrders'), context);
  await ui.flush();
  assert.equal(paths[0], '/admin/orders?id=linked');
  ui.all().find(n => n.type === 'input').props.onChange({ target: { value: 'manual' } });
  ui.all().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  await ui.flush();
  assert.equal(paths.at(-1), '/admin/orders?q=manual');
});

test('order keyword, state and order date persist through partial pages and reset together', async () => {
  const requests = [];
  const ui = await componentHarness(page('LongaoOrders'), { auth: { api: { request: async path => {
    const params = new URLSearchParams(path.split('?')[1]);
    requests.push(Object.fromEntries(params));
    return params.has('q') && !params.has('cursor')
      ? { items: [], truncated: true, nextCursor: 'next' }
      : { items: [], truncated: false };
  } } } });
  await ui.flush();
  const keyword = () => ui.all().find(n => n.props.placeholder === '输入订单号、手机号或乘客姓名').props;
  const date = () => ui.all().find(n => n.props.type === 'date').props;
  const select = () => ui.all().find(n => n.type === 'select').props;
  const query = () => ui.all().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  date().onChange({ target: { value: '2026-12-04' } });
  select().onChange({ target: { value: 'PAID' } });
  for (const q of ['乘客乙', '4321']) {
    keyword().onChange({ target: { value: q } });
    query();
    await ui.flush();
    const filters = { q, state: 'PAID', date: '2026-12-04' };
    assert.deepEqual(requests.at(-1), filters);
    assert.ok(ui.text(ui.render()).includes('当前已扫描部分订单'));
    ui.button('加载更多').props.onClick();
    await ui.flush();
    assert.deepEqual(requests.at(-1), { ...filters, cursor: 'next' });
    assert.ok(!ui.text(ui.render()).includes('当前已扫描部分订单'));
  }
  ui.button('重置').props.onClick();
  await ui.flush();
  assert.deepEqual(requests.at(-1), {});
  assert.deepEqual([keyword().value, select().value, date().value], ['', '', '']);
});
