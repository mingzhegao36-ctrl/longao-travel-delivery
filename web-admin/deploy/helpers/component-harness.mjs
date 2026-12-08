import * as refundForm from '../../src/lib/longao/refund-form.ts';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

export async function componentHarness(file, context) {
  const slots = [];
  let cursor = 0;
  let writes = 0;
  const effects = [];
  const storage = context.storage ?? new Map();
  function memo(value, deps, effect = false) {
    const index = cursor++;
    const previous = slots[index];
    if (!previous || deps.some((dep, i) => dep !== previous.deps[i])) {
      if (effect) effects.push(() => {
        previous?.cleanup?.();
        slots[index].cleanup = value();
      });
      slots[index] = { value, deps };
    }
    return slots[index].value;
  }
  const modules = {
    'lucide-react': new Proxy({}, { get: (_, name) => 'icon-' + String(name) }),
    './ShuttleDialog': { ShuttleDialog: 'shuttle-dialog' },
    './ShuttleTrips': { TripList: 'trip-list', TripManager: 'trip-manager' },
    './StationLibrary': { default: 'station-library' },
    '@/lib/longao/catalog-form': await import('../../src/lib/longao/catalog-form.ts'),
    './CatalogImport': { default: 'catalog-import' },
    './RouteInspector': { default: 'route-inspector' },
    './RouteCanvas': { default: 'route-canvas', RouteDiagram: 'route-diagram' },
    './ServiceCalendar': { default: 'service-calendar' },
    './bus-directory-labels': await import('../../src/pages/admin/bus-directory-labels.ts'),
    './FeeReturnPanel': { default: 'fee-panel' },
    '@/lib/longao/refund-form': refundForm,
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
        return [slots[index], value => {
          writes++;
          slots[index] = typeof value === 'function' ? value(slots[index]) : value;
        }];
      },
      useRef(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = { current: initial };
        return slots[index];
      },
      useEffect: (fn, deps) => memo(fn, deps, true), useCallback: memo,
    },
    'react/jsx-runtime': {
      jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }),
    },
    'react-router-dom': {
      useNavigate: () => path => context.navigate?.(path), useBlocker: () => ({ state: 'unblocked' }),
      useSearchParams: () => [new URLSearchParams(context.query || ''), () => {}], Link: 'link',
    },
    '@/hooks/longao-auth-context': { useLongaoAuth: () => context.auth },
    '@/lib/longao/staff-api': { ApiError: context.ApiError || class extends Error {} },
    '@/lib/longao/types': { money: String, status: String, chinaTime: String, refundKindLabel: String },
    '@/components/BusinessUI': { BusinessModal: 'modal', BusinessTable: 'table', BusinessHeading: 'heading' },
    './OrderActions': { default: 'actions' },
    ...context.modules,
  };
  async function compile(sourceFile) {
    const output = ts.transpileModule(await readFile(sourceFile, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    const exports = {};
    vm.runInNewContext(output, {
      window: { setTimeout, clearTimeout },
      exports, URLSearchParams, Error, structuredClone, navigator: context.navigator, crypto: { randomUUID: () => 'fixture-request-key' },
      sessionStorage: {
        getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key),
      },
      require: name => { assert.ok(modules[name], name); return modules[name]; },
    });
    return exports;
  }
  for (const [name, sourceFile] of Object.entries(context.sources ?? {})) {
    modules[name] = await compile(sourceFile);
  }
  const exports = await compile(file);
  const Component = context.selectComponent?.(exports) ??
    (context.exportName ? exports[context.exportName] : exports.default || exports.StaffConfirmCodePanel);
  function render() { cursor = 0; return Component(context.props || {}); }
  function all(...args) {
    const value = args.length ? args[0] : render();
    if (Array.isArray(value)) return value.flatMap(item => all(item));
    if (!value || typeof value !== 'object') return [];
    return [value, ...all(value.props?.children ?? null), ...all(value.props?.footer ?? null)];
  }
  function text(value) {
    if (Array.isArray(value)) return value.map(text).join('');
    return value && typeof value === 'object' ? text(value.props?.children) : String(value ?? '');
  }
  async function flush() {
    render();
    for (const effect of effects.splice(0)) effect();
    await new Promise(resolve => setImmediate(resolve));
    return render();
  }
  return {
    all, text, render, flush, context,
    button: label => all().find(node => node.type === 'button' && text(node) === label),
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
    get writes() { return writes; },
  };
}
