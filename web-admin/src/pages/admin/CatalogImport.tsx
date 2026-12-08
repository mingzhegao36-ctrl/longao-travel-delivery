import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, CloudUpload, Download, FileSearch } from 'lucide-react';
import type { Catalog, Kind } from '@/lib/longao/types';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ApiError } from '@/lib/longao/staff-api';
import { usePendingRequest } from './use-pending-request';
import { ShuttleDialog } from './ShuttleDialog';
import { routeLabel } from './bus-directory-labels';
import type { WorkbookIssue } from './catalog-workbook';

interface Preview { token: string; createCount: number; existingCount: number; errors: WorkbookIssue[] }
type Parsed = Awaited<ReturnType<typeof import('./catalog-workbook')['parseWorkbook']>>;
export default function CatalogImport({ kind, catalog, ready, loadError, reload, back, parent }: {
  kind: Exclude<Kind,'stations'>; catalog: Catalog; ready: boolean; loadError?: string; reload(): Promise<void>; back(): void; parent?: string;
}) {
  const { api, me } = useLongaoAuth();
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<Parsed>();
  const [preview, setPreview] = useState<Preview>();
  const [errors, setErrors] = useState<WorkbookIssue[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const submitting = useRef(false);
  const { pending, persist, clear } = usePendingRequest<{ key: string }>(
    'longao.catalog.import.' + kind + '.' + me.principal.staffId, p => p.key);
  const path = '/admin/catalog/import/' + kind;
  const noun = kind === 'routes' ? '线路' : '班次';
  const count = parsed?.records.length || 0;
  useEffect(() => () => { generation.current++; }, []);
  function issues(data: WorkbookIssue[], source: Parsed) {
    return data.map(e => ({ ...e, row: source.rowNumbers[e.row - 2] ?? e.row }));
  }
  async function read(file: File) {
    if (submitting.current || pending) return;
    const n = ++generation.current;
    setBusy(true); setParsed(undefined); setPreview(undefined); setErrors([]); setFileName(file.name); setMessage(''); setConfirming(false);
    try {
      if (!/\.xlsx$/i.test(file.name)) throw Error('请选择 .xlsx 工作簿');
      const source = await (await import('./catalog-workbook')).parseWorkbook(file, kind, catalog);
      if (generation.current !== n) return;
      setParsed(source);
      if (source.errors.length) { setErrors(source.errors); return; }
      if (!source.records.length) throw Error('没有可导入的数据行');
      const result = await api.request<Preview>(path, 'POST', { records: source.records });
      if (generation.current !== n) return;
      setPreview(result);
      setErrors(issues(result.errors, source));
    } catch (e) {
      if (generation.current === n) setErrors([{ sheet: noun, row: 0, field: '文件', message: e instanceof Error ? e.message : '文件无法读取' }]);
    } finally { if (generation.current === n) setBusy(false); }
  }
  async function submit() {
    if (!parsed || !preview?.createCount || errors.length || busy || pending || submitting.current) return;
    submitting.current = true;
    setConfirming(false); setBusy(true); setMessage('');
    const key = crypto.randomUUID();
    persist({ key });
    try {
      const result = await api.request<Preview>(path, 'POST', { records: parsed.records, confirm: preview.token }, key);
      if (!clear({ key })) return;
      if (result.errors.length) { setErrors(issues(result.errors, parsed)); setPreview(undefined); return; }
      setParsed(undefined); setPreview(undefined); setFileName('');
      setMessage('已导入 ' + result.createCount + (kind === 'routes' ? ' 条线路草稿' : ' 个可售班次'));
      await reload();
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408) clear({ key });
      setMessage(e instanceof Error ? e.message : '导入失败'); setPreview(undefined);
    } finally { submitting.current = false; setBusy(false); }
  }
  function fileAction(action: () => Promise<void>) {
    void action().catch(e => setMessage(e instanceof Error ? e.message : '文件操作失败'));
  }
  if (!ready) return <><header className="titlebar"><h1>导入{noun}</h1>
    <button onClick={back}><ArrowLeft />返回{parent || noun + '管理'}</button></header>
    <section className="panel section"><p role={loadError || message ? 'alert' : 'status'}>
      {loadError || message || '正在读取站点和线路…'}
    </p>{(loadError || message) && <button disabled={busy} onClick={() => fileAction(reload)}>重新读取</button>}</section></>;
  return <><header className="titlebar"><h1>导入{noun}</h1><button disabled={busy} onClick={back}><ArrowLeft />返回{parent || noun + '管理'}</button></header>
    <div className="importgrid"><section className="panel"><header className="panelhead"><h2>上传{noun}文件</h2></header>
      <div className="section between"><h3><span className="stepnum">1</span> 下载模板</h3>
        <button onClick={() => fileAction(async () => { await (await import('./catalog-workbook')).downloadTemplate(kind,catalog); })}><Download />下载模板</button></div>
      <div className="section"><h3><span className="stepnum">2</span> 上传并校验</h3>
        <div className={'filedrop ' + (over ? 'over' : '')} onDragOver={e => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)} onDrop={e => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) void read(f); }}>
          <CloudUpload className="ico" /><b>将 Excel 文件拖到这里</b><button className="primary" disabled={busy || !!pending} onClick={() => picker.current?.click()}>选择 .xlsx 文件</button>
          <input ref={picker} type="file" accept=".xlsx" disabled={!!pending} onChange={e => {
            const f = e.target.files?.[0]; e.target.value = ''; if (f) void read(f);
          }} /></div><div className="minirow space"><button className="small" disabled={busy || !!pending} onClick={() => fileAction(async () =>
            read(await (await import('./catalog-workbook')).validationExample(kind,catalog)))}><FileSearch />载入校验示例</button></div></div>
      </section><section className="panel"><header className="panelhead"><h2>校验结果</h2>{fileName && <span className={'pill ' + (errors.length ? 'draft' : 'live')}>
        {busy ? '处理中' : errors.length ? '需要修正' : preview?.createCount ? '可以提交' : '无新增'}</span>}</header>
        <div className="padded">{fileName ? <><b>{fileName}</b><div className="metrics"><div><small>读取{noun}</small><b>{count}</b></div>
          <div><small>校验问题</small><b>{errors.length}</b></div><div><small>可提交</small><b>{errors.length ? 0 : preview?.createCount ?? 0}</b></div></div>
          <div className="historyrows" role="status">{errors.map((e,i) => <div className="trace" key={i}><b>{e.sheet} · {e.row ? '第 ' + e.row + ' 行' : '整表'} · {e.field}</b><small>{e.message}</small></div>)}
          {!errors.length && parsed?.records.map((r,i) => <div className="fareline" key={i}>
            {'name' in r ? <><b>{r.name}</b><small>{r.stationIds.length} 站</small></> :
            <><b>{catalog.routes.find(x => x.id === r.routeId) ? routeLabel(catalog.routes.find(x => x.id === r.routeId)!, catalog) : '线路已变更'} · {r.time}</b><small>{r.date} · {r.capacity} 座</small></>}</div>)}</div>
          {!!preview?.existingCount && <p className="note">可导入 {preview.createCount} 条 · 重复 {preview.existingCount} 条</p>}</> :
          !message && <p className="empty">等待上传文件</p>}
          {message && <p role="status" className="note">{message}</p>}</div>
        {(fileName || pending) && <footer className="actions">{!!errors.length && <button onClick={() => fileAction(async () => {
          await (await import('./catalog-workbook')).downloadErrors(errors);
        })}><Download />下载错误清单</button>}
          {pending ? <button disabled={busy} onClick={() => { clear(); setPreview(undefined); fileAction(reload); }}>放弃并解锁</button> :
            <button className="primary" disabled={busy || !!errors.length || !preview?.createCount} onClick={() => setConfirming(true)}>
              <Check />{kind === 'routes' ? '确认导入草稿' : '确认导入并开售'}</button>}</footer>}</section></div>
    {confirming && <ShuttleDialog title={kind === 'routes' ? '将线路导入为草稿' : '导入班次并开售'} close={() => setConfirming(false)}
      footer={<><button onClick={() => setConfirming(false)}>返回</button><button className="primary" onClick={() => void submit()}>确认提交</button></>}>
      <p className="note">{preview?.createCount}{kind === 'routes' ? ' 条线路将保存为草稿。' : ' 个班次将对乘客开售。'}</p></ShuttleDialog>}
  </>;
}
