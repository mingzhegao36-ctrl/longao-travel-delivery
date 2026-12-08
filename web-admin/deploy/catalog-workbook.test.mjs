import { componentHarness } from './helpers/component-harness.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { createServer } from 'vite';

test('sparse Excel worksheets retain their physical row numbers for server-side errors', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, logLevel: 'silent' });
  try {
    const { parseWorkbook } = await server.ssrLoadModule('/src/pages/admin/catalog-workbook.ts');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('班次');
    sheet.addRow(['线路', '始发日期', '发车时刻', '座位数']);
    sheet.getRow(7).values = ['验收线路', '2028-02-29', '23:40', '4'];
    sheet.getRow(12).values = ['验收线路', '2028-02-29', '23:55', '5'];
    const catalog = { routes: [{ id: 'r', name: '验收线路', enabled: true }], stations: [], trips: [] };
    const bytes = await workbook.xlsx.writeBuffer();
    const result = await parseWorkbook(new File([bytes], '班次.xlsx'), 'trips', catalog);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.rowNumbers, [7, 12]);
    assert.deepEqual(result.records.map(row => row.capacity), [4, 5]);
  } finally {
    await server.close();
  }
});

test('templates and uploads wait for the authenticated directory, including on direct navigation', async () => {
  const props = { kind: 'routes', ready: false, catalog: { stations: [], routes: [], trips: [] },
    reload: async () => {}, back() {} };
  const source = path => new URL('../src/pages/admin/' + path, import.meta.url);
  const view = await componentHarness(source('CatalogImport.tsx'), {
    props,
    auth: { me: { principal: { staffId: 'viewer' } }, api: {} },
    sources: { './use-pending-request': source('use-pending-request.ts') },
  });
  await view.flush();
  assert.equal(view.button('下载模板'), undefined);
  assert.equal(view.all().some(node => node.props.type === 'file'), false);
  props.loadError = '站点库读取失败';
  assert.ok(view.button('重新读取'));
  props.ready = true;
  assert.ok(view.button('下载模板'));
  assert.ok(view.all().some(node => node.props.type === 'file'));
});
