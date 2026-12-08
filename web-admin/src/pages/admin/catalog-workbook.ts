import ExcelJS from 'exceljs';
import type { Catalog, Kind, Route, Station } from '@/lib/longao/types';
import { yuanToFen } from '@/lib/longao/catalog-form';
import { routeLabel } from './bus-directory-labels';

export interface WorkbookIssue { sheet: string; row: number; field: string; message: string }
type ImportKind = Exclude<Kind, 'stations'>;
const headings = {
  '线路': ['线路名称'],
  '沿途站点': ['线路行号', '站序', '站点', '距始发分钟'],
  '区间票价': ['线路行号', '上车站', '下车站', '票价（元）'],
  '班次': ['线路', '始发日期', '发车时刻', '座位数'],
};
const stopLabel = (s: Station) => [s.city, s.name].filter(Boolean).join(' · ');
const liveRoutes = (catalog: Catalog) => catalog.routes.filter(r =>
  r.enabled && r.publicBookingEnabled !== false && !r.hiddenFromPublic && !r.salesPaused && !r.deleted);
const routeName = (r: Route, catalog: Catalog) => routeLabel(r, catalog);
function template(kind: ImportKind, catalog: Catalog) {
  const book = new ExcelJS.Workbook();
  const sheet = (name: string, fields: string[]) => {
    const tab = book.addWorksheet(name);
    tab.addRow(fields);
    tab.getRow(1).font = { bold: true, color: { argb: 'FF145CDC' } };
    tab.columns.forEach(column => { column.width = 30; column.numFmt = '@'; });
    tab.views = [{ state: 'frozen', ySplit: 1 }];
    return tab;
  };
  if (kind === 'routes') {
    sheet('线路', headings.线路);
    sheet('沿途站点', headings.沿途站点);
    sheet('区间票价', headings.区间票价);
    const dict = sheet('站点字典', ['站点', '所在城市']);
    catalog.stations.filter(s => s.enabled).forEach(s => dict.addRow([stopLabel(s), s.city]));
  } else {
    sheet('班次', headings.班次);
    const dict = sheet('在售线路', ['线路', '途经站点']);
    liveRoutes(catalog).forEach(r => dict.addRow([routeName(r, catalog),
      r.stationIds.map(id => catalog.stations.find(s => s.id === id)?.name).join(' → ')]));
  }
  sheet('填写说明', ['填写方式']).addRow([kind === 'routes'
    ? '线路行号为本文件「线路」表的行号（首条为 2）。站点从字典复制。站序从 1 开始，始发分钟为 0。'
    : '从在售线路表复制线路名称。日期使用 YYYY-MM-DD，时刻使用 HH:mm。']);
  return book;
}

export async function downloadTemplate(kind: ImportKind, catalog: Catalog) {
  await downloadBook(template(kind, catalog), (kind === 'routes' ? '线路' : '班次') + '导入模板.xlsx');
}
export async function downloadErrors(issues: WorkbookIssue[]) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('错误清单');
  sheet.addRows([['工作表','行号','字段','问题'], ...issues.map(e => [e.sheet, e.row || '整表', e.field, e.message])]);
  sheet.columns.forEach((col, i) => { col.width = i === 3 ? 70 : 20; });
  await downloadBook(book, '导入错误清单.xlsx');
}
export async function validationExample(kind: ImportKind, catalog: Catalog) {
  const book = template(kind, catalog);
  if (kind === 'routes') {
    const stops = catalog.stations.filter(s => s.enabled && !s.deleted).slice(0,2);
    book.getWorksheet('线路')!.addRow([stops.map(s => s.name).join('至') || '校验示例']);
    stops.forEach((s,i) => book.getWorksheet('沿途站点')!.addRow([2,i + 1,stopLabel(s),i * 30]));
    book.getWorksheet('区间票价')!.addRow([2,stops[0] && stopLabel(stops[0]),stops[1] && stopLabel(stops[1]),-1]);
  } else {
    const route = liveRoutes(catalog)[0];
    book.getWorksheet('班次')!.addRow([route && routeName(route,catalog), '', '', 0]);
  }
  return new File([await book.xlsx.writeBuffer() as BlobPart], '校验示例.xlsx');
}

async function downloadBook(book: ExcelJS.Workbook, filename: string) {
  const buffer = await book.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buffer as BlobPart],
    { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export async function parseWorkbook(file: File, kind: ImportKind, catalog: Catalog) {
  if (file.size > 4 * 1024 * 1024) throw new Error('文件超过 4 MB');
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await file.arrayBuffer());
  const errors: WorkbookIssue[] = [];
  const issue = (sheet: string, row: number, field: string, why: string) =>
    errors.push({ sheet, row, field, message: why });
  function rows(name: keyof typeof headings) {
    const tab = book.getWorksheet(name);
    if (!tab) { issue(name, 0, '工作表', '缺少工作表'); return []; }
    if (tab.rowCount > 3001 || tab.columnCount > 31) { issue(name, 0, '工作表', '单表最多 3000 行数据、31 列'); return []; }
    headings[name].forEach((heading, i) => {
      if (tab.getCell(1, i + 1).text.trim() !== heading) issue(name, 1, heading, '表头与模板不符');
    });
    const values: { row: number; cells: string[] }[] = [];
    tab.eachRow((record, row) => {
      if (row === 1) return;
      const cells = headings[name].map((field, index) => {
        const cell = record.getCell(index + 1);
        if (cell.type === ExcelJS.ValueType.Formula) issue(name, row, field, '请填写数值或文本');
        const value = cell.value instanceof Date
          ? cell.value.toISOString().slice(field === '发车时刻' ? 11 : 0, field === '发车时刻' ? 16 : 10)
          : cell.text.trim();
        if (!value) issue(name, row, field, '未填写');
        return value;
      });
      values.push({ row, cells });
    });
    return values;
  }
  if (kind === 'trips') {
    const source = rows('班次');
    const records = source.map(({ row, cells: [label, date, time, seats] }) => {
      const routes = liveRoutes(catalog).filter(r => routeName(r, catalog) === label);
      if (routes.length !== 1) issue('班次', row, '线路', '请从在售线路表选择唯一线路');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
          new Date(date).toISOString().slice(0,10) !== date) issue('班次', row, '始发日期', '日期无效');
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) issue('班次', row, '发车时刻', '时刻无效');
      if (!/^\d+$/.test(seats) || +seats < 1 || +seats > 200) issue('班次', row, '座位数', '须为 1 至 200 的整数');
      return { routeId: routes[0]?.id, date, time, capacity: Number(seats) };
    });
    return { records, errors, rowNumbers: source.map(r => r.row) };
  }
  const lines = rows('线路').map(({ row, cells: [name] }) => ({
    row, name, stops: [] as { id: string; seq: number; minutes: number; row: number }[],
    intervalFares: [] as { fromId: string; toId: string; fareFen: number }[],
  }));
  function station(label: string, sheet: string, row: number, field: string) {
    const matches = catalog.stations.filter(s => s.enabled && stopLabel(s) === label);
    if (matches.length !== 1) issue(sheet, row, field, '请选择站点字典中的唯一站点');
    return matches[0]?.id ?? '';
  }
  for (const { row, cells: [ref, seq, label, minutes] } of rows('沿途站点')) {
    const line = lines.find(l => l.row === Number(ref));
    if (!line) { issue('沿途站点', row, '线路行号', '找不到对应线路'); continue; }
    if (!/^\d+$/.test(seq) || +seq < 1 || line.stops.some(s => s.seq === +seq)) issue('沿途站点', row, '站序', '序号无效或重复');
    if (!/^\d+$/.test(minutes) || +minutes > 1440) issue('沿途站点', row, '距始发分钟', '须为 0 至 1440 的整数');
    const id = station(label, '沿途站点', row, '站点');
    if (line.stops.some(s => s.id === id)) issue('沿途站点', row, '站点', '线路内站点重复');
    line.stops.push({ id, seq: +seq, minutes: +minutes, row });
  }
  for (const line of lines) {
    line.stops.sort((a,b) => a.seq - b.seq);
    if (line.stops.length < 2) issue('线路', line.row, '线路名称', '至少需要两个站点');
    line.stops.forEach((s,i) => {
      if (s.seq !== i + 1) issue('沿途站点', s.row, '站序', '必须连续');
      if ((!i && s.minutes !== 0) || (i && s.minutes <= line.stops[i - 1].minutes))
        issue('沿途站点', s.row, '距始发分钟', '始发为零，随后逐站递增');
    });
  }
  for (const { row, cells: [ref, from, to, yuan] } of rows('区间票价')) {
    const line = lines.find(l => l.row === Number(ref));
    if (!line) { issue('区间票价', row, '线路行号', '找不到对应线路'); continue; }
    const fromId = station(from, '区间票价', row, '上车站');
    const toId = station(to, '区间票价', row, '下车站');
    const ids = line.stops.map(s => s.id);
    if (ids.indexOf(fromId) < 0 || ids.indexOf(toId) <= ids.indexOf(fromId) ||
        line.intervalFares.some(f => f.fromId === fromId && f.toId === toId)) issue('区间票价', row, '下车站', '区间重复或方向错误');
    try {
      const fareFen = yuanToFen(yuan);
      if (fareFen <= 0) throw new Error();
      line.intervalFares.push({ fromId, toId, fareFen });
    } catch { issue('区间票价', row, '票价（元）', '须为正数，最多两位小数'); }
  }
  for (const line of lines) {
    const required = line.stops.length * (line.stops.length - 1) / 2;
    if (line.intervalFares.length < required) issue('线路', line.row, '区间票价', '请为每个正向区间填写票价');
  }
  return { records: lines.map(l => ({ name: l.name, stationIds: l.stops.map(s => s.id),
    travelMinutes: l.stops.map(s => s.minutes), intervalFares: l.intervalFares })), errors, rowNumbers: lines.map(l => l.row) };
}
