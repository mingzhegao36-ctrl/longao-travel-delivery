import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

const source = await readFile(new URL('../src/pages/admin/MiniHome.tsx', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
} }).outputText;

const defaultKeys = [
  'bus', 'rental', 'charter', 'freight', 'official', 'contact',
  'fuel', 'transit', 'rental-link', 'heilongjiang', 'bus-brothers', 'office',
];
async function setup(selected = [], old = {}, metadata = {}) {
  const slots = [];
  const effects = [];
  const calls = [];
  let cursor = 0;
  const settings = { version: 7, background: 'snow-hero', entries: [], featuredRouteIds: selected, ...old };
  const routes = Array.from({ length: 6 }, (_, i) => ({
    id: 'route-' + i, name: '线路' + i, tripCount: i, nextDate: i ? '2026-12-10' : '', bookingAccess: 'PUBLIC',
  }));
  const api = { async request(path, method = 'GET', body) {
    calls.push({ path, method, body });
    if (method === 'GET') return {
      settings, names: Object.fromEntries(defaultKeys.map(key => [key, key])),
      backgrounds: ['service-bus-snow', 'snow-hero'], routes, ...metadata,
    };
    return { ...body, version: body.version + 1 };
  } };
  function memo(value, deps, effect = false) {
    const index = cursor++;
    const old = slots[index];
    if (!old || deps.some((value, offset) => value !== old.deps[offset])) {
      slots[index] = { deps, value };
      if (effect) effects.push(value);
    }
    return slots[index].value;
  }
  const modules = {
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
        return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
      },
      useCallback: memo, useEffect: (effect, deps) => memo(effect, deps, true),
    },
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    '@/components/AdminLayout': { AdminLayout: 'layout' },
    '@/hooks/longao-auth-context': { useLongaoAuth: () => ({ api }) },
  };
  const exports = {};
  vm.runInNewContext(code, { exports, Error, window: { confirm: () => true }, require: name => {
    assert.ok(modules[name], name);
    return modules[name];
  } });
  function render() { cursor = 0; return exports.default(); }
  function all(...args) {
    const value = args.length ? args[0] : render();
    if (Array.isArray(value)) return value.flatMap(node => all(node));
    if (!value || typeof value !== 'object') return [];
    return [value, ...all(value.props?.children ?? null)];
  }
  function text(value) {
    if (Array.isArray(value)) return value.map(text).join('');
    return value && typeof value === 'object' ? text(value.props?.children) : String(value ?? '');
  }
  const button = label => all().find(node => node.type === 'button'
    && (node.props['aria-label'] === label || text(node) === label));
  const checks = () => all().filter(node => node.type === 'input' && node.props.type === 'checkbox');
  async function flush() {
    render();
    for (const effect of effects.splice(0)) effect();
    await new Promise(resolve => setImmediate(resolve));
    render();
  }
  async function click(label) {
    const node = button(label);
    assert.ok(node, label);
    assert.equal(!!node.props.disabled, false, label);
    node.props.onClick();
    await flush();
  }
  function toggle(index, checked) {
    const node = checks()[index];
    assert.equal(!!node.props.disabled, false);
    node.props.onChange({ target: { checked } });
  }
  await flush();
  return { all, text, checks, button, click, toggle, calls };
}

test('homepage editor enforces five choices, allows deselection and saves ordered IDs with CAS version', async () => {
  const ui = await setup();
  assert.match(ui.text(ui.all()), /首页热门直通车（最多选 5 条）/);
  assert.match(ui.text(ui.all()), /未勾选时隐藏「热门直通车」/);
  assert.match(ui.text(ui.all()), /暂无可售班次，首页暂不展示/);
  assert.equal(ui.button('保存首页设置').props.disabled, true);
  for (let i = 0; i < 5; i++) ui.toggle(i, true);
  assert.equal(ui.checks()[5].props.disabled, true);
  assert.equal(ui.checks()[0].props.disabled, false);
  // Handler also refuses an unexpected sixth selection.
  ui.checks()[5].props.onChange({ target: { checked: true } });
  assert.equal(ui.checks()[5].props.checked, false);
  assert.equal(ui.button('上移线路 1').props.disabled, true);
  assert.equal(ui.button('下移线路 5').props.disabled, true);
  await ui.click('上移线路 2');
  await ui.click('下移线路 2');
  await ui.click('取消线路 1');
  ui.toggle(5, true);
  await ui.click('保存首页设置');
  const saved = ui.calls.find(call => call.method === 'POST');
  assert.equal(saved.path, '/admin/mini-home');
  assert.equal(saved.body.version, 7);
  assert.deepEqual(Array.from(saved.body.featuredRouteIds), ['route-2', 'route-0', 'route-3', 'route-4', 'route-5']);
  assert.equal(ui.button('保存首页设置').props.disabled, true);
  assert.match(ui.text(ui.all()), /已保存/);
});

test('homepage editor restores stored order and can clear stale routes to return to automatic mode', async () => {
  const ui = await setup(['missing', 'route-4']);
  assert.match(ui.text(ui.all()), /线路已停用或移除/);
  assert.equal(ui.checks()[4].props.checked, true);
  await ui.click('取消线路 1');
  ui.toggle(4, false);
  await ui.click('保存首页设置');
  const saved = ui.calls.find(call => call.method === 'POST');
  assert.deepEqual(Array.from(saved.body.featuredRouteIds), []);
});

test('旧三入口配置补齐十二入口，保留显隐并替换失效资源', async () => {
  const ui = await setup([], {
    background: 'obsolete-background',
    entries: [
      { key: 'old', visible: true, icon: 'old' },
      { key: 'bus', visible: true, icon: 'old', target: 'old' },
      { key: 'contact', title: '客服热线', visible: false, icon: 'bus' },
      { key: 'office', visible: true, icon: 'office' },
    ],
    appearance: { layout: 'compact', images: { old: 'obsolete', bus: 'kept' } },
  });
  ui.toggle(1, true);
  await ui.click('保存首页设置');
  const saved = ui.calls.find(call => call.method === 'POST').body;
  assert.deepEqual(Array.from(saved.entries, entry => entry.key), defaultKeys);
  assert.equal(saved.entries.length, 12);
  assert.equal(saved.entries.filter(entry => entry.visible).length, 11);
  const contact = saved.entries.find(entry => entry.key === 'contact');
  assert.equal(contact.visible, false);
  assert.equal(contact.title, '客服热线');
  assert.equal(contact.icon, 'bus');
  assert.equal(saved.entries[0].icon, 'bus');
  assert.equal(saved.entries[0].target, undefined);
  assert.equal(saved.background, 'service-bus-snow');
  assert.deepEqual(Object.keys(saved.appearance.images), ['bus']);
});

test('twelve shortcuts support cross-group dragging, renaming and visibility with their default icons', async () => {
  const ui = await setup();
  const images = ui.all().filter(node => node.type === 'img');
  assert.equal(images.length, 12);
  assert.ok(images.some(node => node.props.src === '/mini-home/rental.svg'));
  const rentalButton = ui.all().find(node => node.type === 'button'
    && ui.all(node).some(child => child.type === 'img' && child.props.src === '/mini-home/rental.svg'));
  assert.ok(rentalButton);
  await ui.click(ui.text(rentalButton));
  const name = ui.all().find(node => node.type === 'input' && node.props['aria-label'] === '入口名称');
  name.props.onChange({ target: { value: '租车服务' } });
  const visible = ui.checks()[0];
  assert.equal(visible.props.checked, true);
  visible.props.onChange({ target: { checked: false } });
  assert.ok(ui.all().some(node => node.type === 'input' && node.props['aria-label'] === '上传图标'));
  await ui.click('收起');
  const rows = () => ui.all().filter(node => node.props?.onDrop);
  const handles = () => ui.all().filter(node => node.props?.draggable);
  handles()[11].props.onDragStart({ dataTransfer: { setData() {} } });
  rows()[0].props.onDrop({ preventDefault() {} });
  await ui.click('保存首页设置');
  const saved = ui.calls.find(call => call.method === 'POST').body;
  assert.equal(saved.entries[0].key, 'office');
  const rental = saved.entries.find(entry => entry.key === 'rental');
  assert.equal(rental.title, '租车服务');
  assert.equal(rental.visible, false);
  assert.equal(rental.icon, 'rental');
});

test('Web follows server entry names, order and backgrounds when rendering and saving', async () => {
  const ui = await setup([], {
    entries: [
      { key: 'bus', visible: false, icon: 'removed' },
      { key: 'removed', visible: true, icon: 'removed' },
    ],
    appearance: { layout: 'compact', images: { banner: 'pic', extra: 'icon', removed: 'old' } },
  }, { names: { extra: '临时接驳', bus: '新版直通车' }, backgrounds: ['spring-banner'] });
  assert.match(ui.text(ui.all()), /临时接驳/);
  assert.match(ui.text(ui.all()), /新版直通车/);
  assert.ok(ui.all().some(node => node.type === 'option' && ui.text(node) === 'spring-banner'));
  ui.toggle(0, true);
  await ui.click('保存首页设置');
  const { body } = ui.calls.find(call => call.method === 'POST');
  assert.deepEqual(Array.from(body.entries, e => [e.key, e.icon, e.visible]), [
    ['extra', 'extra', true], ['bus', 'bus', false],
  ]);
  assert.equal(body.background, 'spring-banner');
  assert.deepEqual(Object.keys(body.appearance.images).sort(), ['banner', 'extra']);
});

test('invalid server metadata cannot be saved as an empty homepage', async () => {
  for (const metadata of [{ names: {} }, { names: [] }, { backgrounds: [] }, { backgrounds: [null] }]) {
    const ui = await setup([], {}, metadata);
    assert.match(ui.text(ui.all()), /配置无效/);
    assert.equal(ui.button('保存首页设置'), undefined);
  }
});
