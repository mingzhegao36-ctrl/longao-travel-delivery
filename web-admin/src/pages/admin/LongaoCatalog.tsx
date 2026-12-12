import { ArrowLeft, ArrowUpRight, BusFront, CalendarPlus, Check, MapPin, Pencil, Plus, Route as RouteIcon, Save, Search, Trash2, Upload } from 'lucide-react';
import { TripList, TripManager } from './ShuttleTrips';
import { ShuttleDialog } from './ShuttleDialog';
import StationLibrary from './StationLibrary';
import { localDay, routeLabel } from './bus-directory-labels';
import ServiceCalendar from './ServiceCalendar';
import RouteInspector from './RouteInspector';
import RouteCanvas from './RouteCanvas';
import CatalogImport from './CatalogImport';
import { useEffect, useRef, useState } from 'react';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { Link, useBlocker, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '@/lib/longao/staff-api';
import type { CatalogItem, Kind } from '@/lib/longao/types';
import { localTime, catalogPayload, editCatalog, syncFares, type CatalogForm } from '@/lib/longao/catalog-form';
import { StatusBanner, BusinessModal, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';
import { LongaoTripDriver } from '@/components/LongaoTripDriver';
import TripImpact from './TripImpact';
import type { Trip } from '@/lib/longao/types';

import { usePendingRequest } from './use-pending-request';
import { useCatalogDirectory } from './use-catalog-directory';
import { StationDeleteModal, type DeleteEntry } from './StationDeleteModal';

function LeaveEditorDialog({ dirty, leaving, keep, leave }: {
  dirty: boolean; leaving: boolean; keep(): void; leave(): void;
}) {
  const block = useBlocker(dirty);
  if (!leaving && block.state !== 'blocked') return null;
  const cancel = () => { keep(); if (block.state === 'blocked') block.reset(); };
  return <ShuttleDialog title="离开线路编排？" close={cancel} footer={<>
    <button onClick={cancel}>继续编排</button><button className="danger" onClick={() => {
      leave(); if (block.state === 'blocked') block.proceed();
    }}>丢弃并离开</button></>}><p className="note warn">当前画布有未保存的修改。</p></ShuttleDialog>;
}

export default function CatalogPage({ kind }: { kind: Kind }) {
  const { me } = useLongaoAuth();
  const [params] = useSearchParams();
  const scope = kind === 'trips' ? [params.get('date'), params.get('routeId')].join('/') : '';
  return <LongaoCatalog key={me.principal.staffId + kind + scope} kind={kind} />;
}

function LongaoCatalog({ kind, editingIds = [] }: { kind: Kind; editingIds?: string[] }) {
  const { api, me } = useLongaoAuth();
  const { catalog, ready, applyCatalog, epoch, load, busy, message, setMessage, run } = useCatalogDirectory(api);
  const [selectedRoute, setSelectedRoute] = useState('');
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const requestedDay = params.get('date') || '';
  const initialDay = /^\d{4}-\d{2}-\d{2}$/.test(requestedDay) ? requestedDay : localDay();
  const [selectedDay, setSelectedDay] = useState(initialDay);
  const [selectedMonth, setSelectedMonth] = useState(initialDay.slice(0, 7));
  const [routeStatus, setRouteStatus] = useState('');
  const [filter, setFilter] = useState('');
  const [routeFilter, setRouteFilter] = useState(params.get('routeId') || '');
  const [form, setForm] = useState<CatalogForm>();
  const [quick, setQuick] = useState(false);
  const [tripEdit, setTripEdit] = useState<Trip>();
  const [dialog, setDialog] = useState('');
  const [hint, setHint] = useState('');
  const [dirty, setDirty] = useState(false);
  const autoName = useRef(false);
  useEffect(() => {
    if (!dirty || !form || kind !== 'routes') return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [kind, form, dirty]);
  const saving = useRef(false);
  const [reason, setReason] = useState('');
  const [driverTrip, setDriverTrip] = useState('');
  const [impactTrip, setImpactTrip] = useState<Trip>();
  const storageKey = 'longao.web.catalog.pending.' + me.principal.staffId;
  const [deleting, setDeleting] = useState('');
  type CatalogPending = DeleteEntry | { key: string; kind: Kind; target: string; action?: 'save' };
  const { pending, persist, clearKey: clearPending } = usePendingRequest<CatalogPending>(storageKey, entry => entry.key);
  const names = { routes: '线路', stations: '站点', trips: '班次' };
  function edit(item?: CatalogItem) {
    const editing = item && 'stationIds' in item && item.draft ? { ...item, ...item.draft } : item;
    const value = editCatalog(editing, catalog);
    autoName.current = !item;
    setDirty(false);
    setForm(value);
    setReason((item ? '更新' : '新增') + names[kind]);
    setMessage(undefined);
  }
  function change(patch: Partial<CatalogForm>) {
    if ('name' in patch) autoName.current = false;
    setDirty(true);
    setForm(value => ({ ...value, ...patch }));
  }
  function pasteCoordinates(event: React.ClipboardEvent<HTMLInputElement>) {
    const parts = event.clipboardData.getData('text').trim().split(/[,，]/);
    if (parts.length !== 2) return;
    event.preventDefault();
    change({ latitude: parts[0].trim(), longitude: parts[1].trim() });
  }
  function updateStations(stationIds: string[]) {
    if (!form) return;
    const travelMinutes: Record<string, number> = {};
    let same = true;
    stationIds.forEach((id, i) => {
      same = same && id === form.stationIds[i];
      if (!i) travelMinutes[id] = 0;
      else if (same && form.travelMinutes[id] !== undefined) travelMinutes[id] = form.travelMinutes[id];
    });
    const name = !autoName.current ? form.name : stationIds.length > 1
      ? (stationName(stationIds[0]) + '至' + stationName(stationIds.at(-1))).slice(0,60)
      : stationIds.length ? stationName(stationIds[0]) + '出发' : '';
    const value = { ...form, stationIds, name, travelMinutes };
    syncFares(value);
    setDirty(true);
    setForm(value);
  }
  async function save(id: string, item: Record<string, unknown>, changeReason: string, notice = '已保存，目录已更新。', dispatch?: { token: string; driver: string }) {
    if (busy || pending || saving.current) return;
    if (!changeReason.trim()) throw new Error('请填写变更原因。');
    const generation = epoch.current;
    const body = { item, reason: changeReason.trim(), ...(dispatch ? { dispatch } : {}) };
    const entry = { key: crypto.randomUUID(), kind, target: id || 'new' };
    persist(entry);
    saving.current = true;
    try {
      const saved = await api.request<CatalogItem>('/admin/catalog/' + kind + (id ? '/' + encodeURIComponent(id) : ''), 'POST', body, entry.key);
      if (generation !== epoch.current || !clearPending(entry.key)) return;
      setDirty(false);
      setForm(undefined);
      setTripEdit(undefined);
      setDialog('');
      if (kind === 'routes' && saved?.id) {
        setFilter(''); setRouteStatus(''); setSelectedRoute(saved.id);
      }
      await load();
      if (generation === epoch.current) setMessage({ tone: 'info', text: notice });
    } catch (err) {
      if (generation !== epoch.current) return;
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408) clearPending(entry.key);
      throw err;
    } finally {
      saving.current = false;
    }
  }
  async function toggleBooking(item: typeof catalog.routes[number]) {
    const draft = editCatalog(item, catalog);
    const publish = !item.enabled || item.hiddenFromPublic || !item.publicBookingEnabled || item.salesPaused;
    draft.enabled = true;
    draft.hiddenFromPublic = !publish;
    draft.publicBookingEnabled = publish;
    draft.salesPaused = !publish;
    const body = catalogPayload('routes', draft, catalog);
    if (!item.travelMinutes && 'travelMinutes' in body) delete body.travelMinutes;
    await save(item.id, body, publish ? '上架线路' : '下架线路');
  }
  async function lookupSave() {
    if (!pending || pending.action === 'delete') return;
    const generation = epoch.current;
    const query = new URLSearchParams({ kind: pending.kind, target: pending.target });
    await api.request('/admin/catalog/results/' + pending.key + '?' + query);
    if (generation !== epoch.current || !clearPending(pending.key)) return;
    setForm(undefined);
    setTripEdit(undefined);
    setDirty(false);
    await load();
    if (generation === epoch.current) setMessage({ tone: 'info', text: '原保存结果已核对。' });
  }
  const deleteEntry = pending?.action === 'delete' ? pending : undefined;
  const deleteKind = deleteEntry?.kind ?? kind;
  const deleteTarget = catalog[deleteKind].find(item => item.id === deleting);
  const stationName = (id?: string) => catalog.stations.find(s => s.id === id)?.name
    ?? (id && catalog.archivedStationNames?.[id] ? catalog.archivedStationNames[id] + '（已删除）' : '历史记录');
  const routeState = (route: typeof catalog.routes[number]) =>
    !route.enabled ? '草稿' : route.salesPaused || route.hiddenFromPublic || !route.publicBookingEnabled ? '已下架' : '已上架';
  const visibleRoutes = catalog.routes.filter(route =>
    (!routeStatus || routeState(route) === routeStatus) &&
    [route.name, ...route.stationIds.map(stationName)].some(name => name.toLowerCase().includes(filter.trim().toLowerCase())));
  const selected = visibleRoutes.find(r => r.id === selectedRoute) ?? visibleRoutes[0];
  const calendarCounts: Record<string, number> = {};
  for (const trip of catalog.trips) {
    const day = localTime(trip.departureAt).slice(0, 10);
    if (!trip.cancelledAt && !trip.suspension && (!routeFilter || routeFilter === trip.routeId)) {
      calendarCounts[day] = (calendarCounts[day] ?? 0) + 1;
    }
  }
  const batchQuery = new URLSearchParams();
  if (routeFilter) batchQuery.set('routeId', routeFilter);
  if (selectedDay) batchQuery.set('date', selectedDay);
  const batchPath = '/admin/batch-schedules?' + batchQuery;
  const stationView = dialog === 'stations' || (kind === 'routes' && params.get('view') === 'stations');
  const title = kind === 'routes' ? '线路管理' : kind === 'stations' ? '站点库' : '班次管理';
  const linked = catalog.trips.filter(t => t.routeId === (form?.id || selected?.id));
  const unavailable = busy || !!pending;
  function checkDelete(item: CatalogItem) {
    if ('stationIds' in item && linked.length) {
      setHint('该线路还有 ' + linked.length + ' 个班次。点击发车时刻查看班次。无订单、锁座和履约记录的班次可永久删除，全部移除后可删除线路。');
      setDialog('线路已关联班次');
    } else if (kind === 'stations') {
      const routes = catalog.routes.filter(r => r.stationIds.includes(item.id) || r.draft?.stationIds.includes(item.id));
      const trips = catalog.trips.filter(t => t.stopTimes?.some(s => s.stationId === item.id));
      if (routes.length || trips.length || editingIds.includes(item.id)) {
        setHint(['“' + stationName(item.id) + '”已被占用', routes.length ? routes.length + ' 条线路' : '',
          trips.length ? trips.length + ' 个班次' : '', editingIds.includes(item.id) ? '当前编排画布' : ''].filter(Boolean).join(' · '));
        setDialog('站点正在使用');
      } else setDeleting(item.id);
    } else if (selected) setDeleting(selected.id);
  }
  function writeRoute(publish: boolean) {
    if (!form) return;
    const payload = catalogPayload('routes', { ...form, enabled: publish, salesPaused: !publish,
      hiddenFromPublic: !publish, publicBookingEnabled: publish }, catalog);
    return save(form.id, { ...payload, draftOnly: !publish }, publish ? '发布上架' : '保存线路草稿',
      publish ? '线路已上架，可以排班。' : '草稿已保存。');
  }
  function validateRoute(publish: boolean) {
    if (!form) return;
    const issues = [];
    if (!form.name.trim()) issues.push('请填写线路名称');
    if (form.stationIds.length < (publish ? 2 : 1)) issues.push(publish ? '至少选择两个站点' : '先选择一个站点');
    if (publish && form.stationIds.some((id, i, ids) => i > 0 && (!Number.isInteger(form.travelMinutes[id]) ||
      form.travelMinutes[id] <= (form.travelMinutes[ids[i - 1]] ?? 0) || form.travelMinutes[id] > 1440))) issues.push('后续站点的累计分钟须逐站递增');
    if (publish && form.fares.some(f => !/^\d{1,6}(\.\d{1,2})?$/.test(f.yuan) || Number(f.yuan) <= 0)) issues.push('请为每个可售区间填写有效票价');
    if (issues.length) { setHint(issues.join('。')); setDialog('请完善线路'); return; }
    if (publish) setDialog('发布线路并上架');
    else void run(async () => { await writeRoute(false); });
  }
  const lookupButton = <button type="button" className={secondaryButton} disabled={busy}
    onClick={() => void run(lookupSave)}>查询原保存结果</button>;
  const unlockButton = <button type="button" className={secondaryButton} disabled={busy} onClick={() => {
    if (pending && clearPending(pending.key)) void run(load);
  }}>放弃并解锁</button>;
  const actionDialogs = <>
    {stationView && <ShuttleDialog title="站点库" close={closeLibrary} footer={<button onClick={closeLibrary}><Check />完成</button>}>
      <LongaoCatalog kind="stations" editingIds={form?.stationIds} /></ShuttleDialog>}
    {['线路已关联班次','站点正在使用','请完善线路'].includes(dialog) &&
      <ShuttleDialog title={dialog} close={() => setDialog('')} footer={<button className="primary" onClick={() => setDialog('')}>知道了</button>}>
        <p className="note warn">{hint}</p>
        {dialog === '线路已关联班次' && <div className="catalog-list">{[...linked]
          .sort((a, b) => Date.parse(a.departureAt) - Date.parse(b.departureAt))
          .map(trip => <Link key={trip.id} className="catalog-row" to={'/admin/schedules?' + new URLSearchParams({
            routeId: trip.routeId, date: localTime(trip.departureAt).slice(0, 10),
          })}><span>{localTime(trip.departureAt).replace('T', ' ')}</span><span>查看班次 →</span></Link>)}</div>}
      </ShuttleDialog>}
    {kind === 'routes' && form && <LeaveEditorDialog dirty={dirty} leaving={dialog === '离开线路编排？'}
      keep={() => setDialog('')} leave={() => { setDialog(''); setDirty(false); setForm(undefined); }} />}
    {dialog === '发布线路并上架' && <ShuttleDialog title={dialog} close={() => setDialog('')} footer={<><button onClick={() => setDialog('')}>返回</button>
      <button className="primary" disabled={unavailable} onClick={() => { setDialog(''); void run(async () => { await writeRoute(true); }); }}>确认上架</button></>}>
      <p className="note">{linked.length && form?.id ? '已有 ' + linked.length + ' 个班次保留建班时的站序与票价，本次发布用于后续新排班。' : '发布后可为这条线路排班。'}</p></ShuttleDialog>}
    {dialog === '上下架' && selected && <ShuttleDialog title={routeState(selected) === '已上架' ? '下架线路' : '重新上架线路'} close={() => setDialog('')}
      footer={<><button onClick={() => setDialog('')}>返回</button><button className="primary" disabled={unavailable} onClick={() => {
        setDialog(''); void run(() => toggleBooking(selected));
      }}>{routeState(selected) === '已上架' ? '确认下架' : '确认上架'}</button></>}>
      <p className="note">{'涉及 ' + linked.filter(t => t.enabled && !t.suspension && !t.salesPaused &&
        Date.parse(t.stopTimes.at(-2)?.departureAt || t.departureAt) - (catalog.saleSettings?.cutoffMinutes ?? 0) * 60000 > Date.now()).length
        + ' 个已开放班次。' + (routeState(selected) === '已上架' ? '下架后停止新售，已有订单保留。' : '上架后仍在售的班次可重新查票。')}</p></ShuttleDialog>}
  </>;
  function closeLibrary() {
    setDialog('');
    if (params.get('view') === 'stations') {
      const next = new URLSearchParams(params); next.delete('view'); setParams(next, { replace: true });
    }
    void run(load);
  }
  const banner = message && <p role={message.tone === 'error' ? 'alert' : 'status'} className={'sh-alert note ' + (message.tone === 'error' ? 'err' : '')}>{message.text}</p>;
  if (form && kind === 'routes') return <div className="shuttle-view"><header className="titlebar"><div><h1>{form.id ? '编辑线路' : '新增线路'}</h1>
    <p>依次点选站点组成线路，再点区间填入票价。</p></div><div className="group">
    <button disabled={unavailable} onClick={() => dirty ? setDialog('离开线路编排？') : setForm(undefined)}><ArrowLeft />返回目录</button>
    {pending ? <>{lookupButton}{unlockButton}</> : <><button disabled={busy} onClick={() => validateRoute(false)}><Save />保存草稿</button>
      <button className="primary" disabled={busy} onClick={() => validateRoute(true)}><Check />发布上架</button></>}</div></header>
    {banner}{message?.tone === 'error' && form.id && /已被更新|版本已变化/.test(message.text) && <div className="group space-bottom">
      <button onClick={() => void run(async () => {
        const latest = await api.request<typeof catalog>('/admin/catalog'); applyCatalog(latest);
        const route = latest.routes.find(r => r.id === form.id);
        if (!route) throw Error('线路已删除，可另存新线路');
        edit(route);
      })}>载入最新线路</button>
      <button onClick={() => { change({ id: '', version: 0 }); setMessage(undefined); }}>另存新线路</button></div>}
    <RouteCanvas catalog={catalog} form={form} change={change} reorder={updateStations} manage={() => setDialog('stations')} />
    {actionDialogs}</div>;
  if (kind !== 'stations' && params.get('view') === 'import') return <div className="shuttle-view"><CatalogImport kind={kind}
    catalog={catalog} ready={ready} loadError={message?.tone === 'error' ? message.text : undefined} reload={load} back={() => { const next = new URLSearchParams(params); next.delete('view'); setParams(next); }} /></div>;
  return <div className="shuttle-view">
    {kind !== 'stations' && <header className="titlebar"><div><h1>{title}</h1>
      <p>{kind === 'routes' ? '维护直通车的站序、区间票价和小程序上架状态。' : '按发车日查看库存、调整座位和车务安排。'}</p></div><div className="group">
      {kind === 'routes' && <button onClick={() => setDialog('stations')}><MapPin />站点库</button>}
      <button onClick={() => { const next = new URLSearchParams(params); next.set('view','import'); setParams(next); }}><Upload />导入{names[kind]}</button>
      {kind === 'trips' ? <><button onClick={() => navigate(batchPath + '&single=1')}><Plus />新增班次</button>
        <Link className="link-button primary" to={batchPath}><CalendarPlus />批量排班</Link></> :
        <button className="primary" disabled={unavailable} onClick={() => edit()}><Plus />新增线路</button>}
    </div></header>}
    {kind === 'trips' && <section className="panel"><header className="panelhead"><h2>发车日历</h2></header><div className="section"><ServiceCalendar
      initialMonth={selectedMonth} dates={selectedDay ? [selectedDay] : []} counts={calendarCounts} onMonth={month => { setSelectedMonth(month);
        setSelectedDay(current => {
          if (!current) return '';
          const [year, number] = month.split('-').map(Number);
          const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
          return month + '-' + String(Math.min(Number(current.slice(-2)), last)).padStart(2, '0');
        }); }}
      onChange={days => { setSelectedDay(days[0] || ''); if (days[0]) setSelectedMonth(days[0].slice(0,7)); }} /></div></section>}
    {banner}
    {pending && <div className={panel + ' mb-5 space-y-3'}>
      <p>{deleteEntry ? '上一笔' + names[deleteKind] + '删除结果尚未核对。' : '原保存结果尚未核对。'}
        放弃核对将解锁操作并刷新目录。</p>
      <div className="flex flex-wrap gap-3">
        {deleteEntry
          ? <button className={secondaryButton} disabled={busy}
              onClick={() => setDeleting(deleteEntry.target)}>核对删除结果</button>
          : lookupButton}
        {unlockButton}
      </div>
    </div>}
    {kind === 'routes' && <div className="split"><section className="panel"><header className="panelhead"><h2>线路目录</h2>
      <span className="daycount">{catalog.routes.length} 条线路</span></header><div className="filters">
      <label className="search"><Search className="ico" /><input aria-label="搜索线路、站点" placeholder="搜索线路、站点" value={filter} onChange={e => setFilter(e.target.value)} /></label>
      <div className="seg">{['','已上架','草稿','已下架'].map(key => <button className={key === routeStatus ? 'on' : ''} key={key}
        aria-pressed={routeStatus === key} onClick={() => setRouteStatus(key)}>{key || '全部'} {catalog.routes.filter(r => !key || routeState(r) === key).length}</button>)}</div></div>
      <div className="list">{visibleRoutes.map(r => { const index = catalog.routes.indexOf(r) % 6;
        return <button key={r.id} className={'routeitem route-card ' + (selected?.id === r.id ? 'active' : '')} aria-pressed={selected?.id === r.id} onClick={() => setSelectedRoute(r.id)}>
          <span className={'square c' + index}>{index % 2 ? <BusFront /> : <RouteIcon />}</span><span><b>{r.name}</b>
          <small>{catalog.routes.filter(x => x.name === r.name).length > 1 ? routeLabel(r,catalog).slice(r.name.length + 3)
            : [r.stationIds[0], r.stationIds.at(-1)].filter(Boolean).map(stationName).join(' → ')}</small></span>
          <span className="right"><span className={'pill ' + (routeState(r) === '已上架' ? 'live' : routeState(r) === '草稿' ? 'draft' : '')}>{routeState(r)}</span></span></button>; })}
      {!visibleRoutes.length && <p className="empty">没有匹配线路</p>}</div></section>
      {selected ? <RouteInspector key={selected.id} route={selected} trips={catalog.trips} stationName={stationName} city={id => catalog.stations.find(s => s.id === id)?.city || ''}>
        <button disabled={unavailable} onClick={() => edit(selected)}><Pencil />{!selected.enabled ? '编排并上架' : selected.draft ? '继续编排' : '编辑线路'}</button>
        {selected.enabled && <button className="small" disabled={unavailable} onClick={() => setDialog('上下架')}>{routeState(selected) === '已上架' ? '下架' : '重新上架'}</button>}
        <button className="small ghost text-error" disabled={unavailable} onClick={() => checkDelete(selected)}>
          <Trash2 size={15} />删除线路
        </button>
        {selected.enabled && <Link className="link-button end" to={'/admin/schedules?routeId=' + encodeURIComponent(selected.id)}>查看班次<ArrowUpRight /></Link>}
      </RouteInspector> : <section className="panel empty">请先选择或新增一条线路。</section>}</div>}
    {kind === 'stations' && <StationLibrary stations={catalog.stations} busy={unavailable} edit={edit} remove={checkDelete} add={async (name, city) => {
      if (unavailable) return false;
      let done = false;
      await run(async () => {
        await save('', catalogPayload('stations', { ...editCatalog(), name, city }, catalog), '新增站点', '已新增站点。');
        done = true;
      });
      return done;
    }} />}
    {kind === 'trips' && <TripList catalog={catalog} wholeMonth={!selectedDay} trips={catalog.trips.filter(t => localTime(t.departureAt).startsWith(selectedDay || selectedMonth))}
      locked={unavailable} remove={t => setDeleting(t.id)} changeSales={t => {
        const pause = t.enabled && !t.salesPaused;
        const action = pause ? '停售' : '恢复开售';
        const name = t.routePlan?.name || catalog.routes.find(r => r.id === t.routeId)?.name || '直通车';
        if (!confirm(action + '「' + name + ' · ' + localTime(t.departureAt).replace('T', ' ') + '」？'
          + (pause ? '已有订单继续有效。' : '符合条件的区间将重新开放购票。'))) return;
        void run(() => save(t.id, {
          version: t.version, routeId: t.routeId, stopTimes: t.stopTimes, vehiclePlate: t.vehiclePlate || '',
          fareFen: t.fareFen, capacity: t.capacity, enabled: true, salesPaused: pause, manageTrip: true,
        }, action, '班次已' + action + '。'));
      }}
      routeFilter={routeFilter} setRoute={setRouteFilter} stationName={stationName}
      dispatch={t => { setQuick(true); setTripEdit(t); setMessage(undefined); }}
      manage={t => { setQuick(false); setTripEdit(t); setMessage(undefined); }} />}
    {tripEdit && <TripManager quick={quick} key={tripEdit.id} trip={tripEdit} catalog={catalog} busy={busy}
      pendingControls={pending ? <>{lookupButton}{unlockButton}</> : undefined} message={message?.tone === 'error' ? message.text : ''}
      submit={(item, why, dispatch) => run(() => save(tripEdit.id, item, why, quick ? '派车安排已保存。' : '班次已更新。', dispatch))}
      remove={() => { setDeleting(tripEdit.id); setTripEdit(undefined); }}
      close={() => { if (!busy) setTripEdit(undefined); }} impact={() => setImpactTrip(tripEdit)} grant={() => setDriverTrip(tripEdit.id)} />}
    {actionDialogs}
    {form && <BusinessModal title="编辑站点" close={() => { if (!busy && !pending) setForm(undefined); }}>
      <form className="space-y-5" onSubmit={event => {
        event.preventDefault();
        void run(() => save(form.id, catalogPayload('stations', form, catalog), reason));
      }}>
        {kind === 'stations' && <>
          <label>站点名称<input required className={field} value={form.name} onChange={e => change({ name: e.target.value })} /></label>
          <label>所在城市<input className={field} value={form.city} onChange={e => change({ city: e.target.value })} /></label>
          <label className="block space-y-2 text-sm">详细地址
            <input className={field} value={form.address} onChange={event => change({ address: event.target.value })} />
          </label>
          <label className="block space-y-2 text-sm">乘车指引
            <textarea className={field} value={form.guidance} onChange={event => change({ guidance: event.target.value })} />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block space-y-2 text-sm">纬度（GCJ-02）
              <input className={field} onPaste={pasteCoordinates} inputMode="decimal" placeholder="可选，-90 至 90"
                value={form.latitude} onChange={event => change({ latitude: event.target.value })} />
            </label>
            <label className="block space-y-2 text-sm">经度（GCJ-02）
              <input className={field} onPaste={pasteCoordinates} inputMode="decimal" placeholder="可选，-180 至 180"
                value={form.longitude} onChange={event => change({ longitude: event.target.value })} />
            </label>
          </div>
          <p className="text-sm text-on-surface-variant">经纬度同时填写或同时留空，最多6位小数，用于乘车站点地图导航。</p>
        </>}
        {<div className="flex flex-wrap gap-5">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.enabled} onChange={event => change({ enabled: event.target.checked })} />
            <span>启用</span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.salesPaused} onChange={event => change({ salesPaused: event.target.checked })} />
            <span>暂停新售</span>
          </label>
        </div>}
        <label className="block space-y-2 text-sm">变更原因<input required className={field} value={reason} onChange={event => setReason(event.target.value)} /></label>
        {message && <StatusBanner tone={message.tone}>{message.text}</StatusBanner>}
        {pending ? <div className="flex flex-wrap gap-2">{lookupButton}{unlockButton}</div> :
          <button type="submit" className={primaryButton} disabled={busy}>保存</button>}
      </form>
    </BusinessModal>}
    {deleting && <StationDeleteModal key={deleting} kind={deleteKind} item={deleteTarget}
      label={deleteTarget && 'routeId' in deleteTarget
        ? (deleteTarget.routePlan?.name || catalog.routes.find(r => r.id === deleteTarget.routeId)?.name || '直通车')
          + ' · ' + localTime(deleteTarget.departureAt).replace('T', ' ')
        : undefined}
      api={api} storageKey={storageKey} pending={deleteEntry} close={() => setDeleting('')}
      clearPending={clearPending} persist={persist} finish={(notice, latest) => {
        applyCatalog(latest);
        setMessage({ tone: latest ? 'info' : 'error', text: notice });
        setDeleting('');
      }} />}
    {driverTrip && <BusinessModal title="指定核销司机与站点" close={() => setDriverTrip('')}><LongaoTripDriver tripId={driverTrip} csrf={me.csrfToken} /></BusinessModal>}
    {impactTrip && <BusinessModal title="班次影响与停运" close={() => setImpactTrip(undefined)}><TripImpact trip={impactTrip} updated={load} /></BusinessModal>}
  </div>;
}
