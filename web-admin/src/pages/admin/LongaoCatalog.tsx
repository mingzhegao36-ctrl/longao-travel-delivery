import { useEffect, useRef, useState } from 'react';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError } from '@/lib/longao/staff-api';
import type { CatalogItem, Kind } from '@/lib/longao/types';
import { chinaTime } from '@/lib/longao/types';
import { catalogPayload, editCatalog, routeStationChoices, syncFares, type CatalogForm } from '@/lib/longao/catalog-form';
import { StatusBanner, StatusBadge, actionLinkButton, BusinessHeading, BusinessModal, BusinessTable, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';
import { LongaoTripDriver } from '@/components/LongaoTripDriver';
import TripImpact from './TripImpact';
import type { Trip } from '@/lib/longao/types';

import { usePendingRequest } from './use-pending-request';
import { useCatalogDirectory } from './use-catalog-directory';
import { StationDeleteModal, type DeleteEntry } from './StationDeleteModal';

export default function CatalogPage({ kind }: { kind: Kind }) {
  const { me } = useLongaoAuth();
  return <LongaoCatalog key={me.principal.staffId + kind} kind={kind} />;
}

function LongaoCatalog({ kind }: { kind: Kind }) {
  const { api, me } = useLongaoAuth();
  const { catalog, applyCatalog, epoch, load, busy, message, setMessage, run } = useCatalogDirectory(api);
  const [filter, setFilter] = useState('');
  const [params] = useSearchParams();
  const [routeFilter, setRouteFilter] = useState(params.get('routeId') || '');
  const [statusFilter, setStatusFilter] = useState('');
  const [futureOnly, setFutureOnly] = useState(false);
  const [vehicles, setVehicles] = useState<{id: string; plate: string; seats: number; enabled: boolean}[]>([]);
  const [form, setForm] = useState<CatalogForm>();
  const tripEditorOpen = kind === 'trips' && !!form;
  useEffect(() => {
    if (!tripEditorOpen) return;
    let active = true;
    api.request<{items: typeof vehicles}>('/admin/fleet').then(fleet => {
      if (active) setVehicles(fleet.items.filter(vehicle => vehicle.enabled));
    }).catch(() => { if (active) setVehicles([]); });
    return () => { active = false; };
  }, [api, tripEditorOpen]);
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
    const value = editCatalog(item, catalog);
    if (!item && kind === 'trips') {
      const route = catalog.routes.find(r => r.id === routeFilter);
      if (route) {
        value.routeId = route.id;
        value.times = route.stationIds.map(stationId => ({ stationId, arrivalAt: '', departureAt: '' }));
      }
    }
    setForm(value);
    setReason((item ? '更新' : '新增') + names[kind]);
    setMessage(undefined);
  }
  function change(patch: Partial<CatalogForm>) {
    setForm(value => ({ ...value, ...patch }));
  }
  function pasteCoordinates(event: React.ClipboardEvent<HTMLInputElement>) {
    const parts = event.clipboardData.getData('text').trim().split(/[,，]/);
    if (parts.length !== 2) return;
    event.preventDefault();
    change({ latitude: parts[0].trim(), longitude: parts[1].trim() });
  }
  function moveStation(index: number, step: number) {
    const stationIds = [...form.stationIds];
    [stationIds[index], stationIds[index + step]] = [stationIds[index + step], stationIds[index]];
    updateStations(stationIds);
  }
  function chooseStation(id: string, checked: boolean) {
    updateStations(checked ? [...form.stationIds, id] : form.stationIds.filter(key => key !== id));
  }
  function updateStations(stationIds: string[]) {
    const value = { ...form, stationIds };
    syncFares(value);
    change(value);
  }
  async function save(id: string, item: ReturnType<typeof catalogPayload>, changeReason: string, notice = '已保存，目录已更新。') {
    if (busy || pending || saving.current) return;
    if (!changeReason.trim()) throw new Error('请填写变更原因。');
    const generation = epoch.current;
    const body = { item, reason: changeReason.trim() };
    const entry = { key: crypto.randomUUID(), kind, target: id || 'new' };
    persist(entry);
    saving.current = true;
    try {
      await api.request('/admin/catalog/' + kind + (id ? '/' + encodeURIComponent(id) : ''), 'POST', body, entry.key);
      if (generation !== epoch.current || !clearPending(entry.key)) return;
      setForm(undefined);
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
  async function toggleEnabled(item: CatalogItem) {
    if ('suspension' in item && item.suspension) return;
    const draft = editCatalog(item, catalog);
    draft.enabled = !item.enabled;
    const payload = catalogPayload(kind, draft, catalog);
    // Preserve the stored timestamps (including seconds) and fares when only switching availability.
    const exact = 'routeId' in item ? { stopTimes: item.stopTimes } : 'stationIds' in item ? { intervalFares: item.intervalFares } : {};
    const action = draft.enabled ? '启用' : '停用';
    await save(item.id, { ...payload, ...exact, salesPaused: item.salesPaused === true }, action + names[kind], names[kind] + '已' + action + '。');
  }
  async function toggleBooking(item: typeof catalog.routes[number]) {
    const draft = editCatalog(item, catalog);
    draft.publicBookingEnabled = !item.publicBookingEnabled;
    const action = draft.publicBookingEnabled ? '开放售票' : '关闭售票';
    await save(item.id, { ...catalogPayload('routes', draft, catalog), salesPaused: item.salesPaused === true,
      intervalFares: item.intervalFares }, action, '线路已' + action + '。');
  }
  async function lookupSave() {
    if (!pending || pending.action === 'delete') return;
    const generation = epoch.current;
    const query = new URLSearchParams({ kind: pending.kind, target: pending.target });
    await api.request('/admin/catalog/results/' + pending.key + '?' + query);
    if (generation !== epoch.current || !clearPending(pending.key)) return;
    setForm(undefined);
    await load();
    if (generation === epoch.current) setMessage({ tone: 'info', text: '原保存结果已核对。' });
  }
  const deleteEntry = pending?.action === 'delete' ? pending : undefined;
  const deleteKind = deleteEntry?.kind ?? (kind === 'routes' ? 'routes' : 'stations');
  const stationName = (id: string) => catalog.stations.find(s => s.id === id)?.name
    ?? (catalog.archivedStationNames?.[id] ? catalog.archivedStationNames[id] + '（已删除）' : id);
  const choices = routeStationChoices(catalog, form?.stationIds ?? []);
  const routeName = (id: string) => catalog.routes.find(route => route.id === id)?.name
    ?? (catalog.archivedRouteNames?.[id] ? catalog.archivedRouteNames[id] + '（已删除）' : id);
  const label = (item: CatalogItem) => 'name' in item ? item.name : routeName(item.routeId);
  const rows = catalog[kind].filter(item => label(item).includes(filter) && (!('routeId' in item) || (
    (!routeFilter || item.routeId === routeFilter) && (!futureOnly || Date.parse(item.departureAt) > Date.now()) &&
    (!statusFilter || statusFilter === (!item.enabled ? 'disabled' : item.salesPaused ? 'paused' : 'enabled'))
  )));
  const queryFor = (id: string) => id ? '?routeId=' + encodeURIComponent(id) : '';
  const title = kind === 'routes' ? '线路管理' : kind === 'stations' ? '站点管理' : '班次管理';
  const lookupButton = <button type="button" className={secondaryButton} disabled={busy}
    onClick={() => void run(lookupSave)}>查询原保存结果</button>;
  const unlockButton = <button type="button" className={secondaryButton} disabled={busy} onClick={() => {
    if (pending && clearPending(pending.key)) void run(load);
  }}>放弃并解锁</button>;
  return <>
    <BusinessHeading title={title} description={kind === 'trips' ? '维护发车时刻、座位容量与司机核销安排，时间均为北京时间。' : kind === 'routes' ? '设置沿途站点、区间票价和小程序售票状态。' : '维护乘客上下车站点与乘车指引。'}>
      {kind === 'trips' && <Link className={secondaryButton} to={'/admin/batch-schedules' + queryFor(routeFilter)}>去批量排班</Link>}
      <button className={primaryButton} disabled={busy || !!pending} onClick={() => edit()}><span aria-hidden="true">＋ </span>新增{names[kind]}</button>
    </BusinessHeading>
    <div className={`${panel} mb-6 flex flex-wrap gap-3`}><input aria-label="搜索目录" className={field + ' flex-1'} value={filter} onChange={event => setFilter(event.target.value)} placeholder="搜索线路或站点名称" /><button className={secondaryButton} disabled={busy} onClick={() => void run(load)}>刷新目录</button></div>
    {kind === 'trips' && <div className={panel + ' mb-4 flex flex-wrap items-center gap-3'}>
      <select aria-label="筛选线路" className={field} value={routeFilter} onChange={e => setRouteFilter(e.target.value)}>
        <option value="">全部线路</option>{[...new Set([...catalog.routes.map(r => r.id), ...catalog.trips.map(t => t.routeId)])].map(id => <option key={id} value={id}>{routeName(id)}</option>)}
      </select>
      <select aria-label="筛选状态" className={field} value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
        <option value="">全部状态</option><option value="enabled">启用</option><option value="paused">暂停新售</option><option value="disabled">停用</option>
      </select>
      <label><input type="checkbox" checked={futureOnly} onChange={e => setFutureOnly(e.target.checked)} /> 仅看未来班次</label>
    </div>}
    {message && <StatusBanner tone={message.tone} className="mb-4">{message.text}</StatusBanner>}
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
    <BusinessTable headings={[names[kind] + '名称', kind === 'trips' ? '发车 / 容量' : kind === 'routes' ? '沿途站点' : '地址', '状态', '版本', '操作']} empty={!rows.length ? '暂无匹配记录' : undefined}>
      {rows.map(item => {
        const closed = 'stationIds' in item && !item.publicBookingEnabled;
        const state = !item.enabled ? '停用' : item.salesPaused ? '暂停新售' : closed ? '已启用·未开售' : '启用';
        return <tr key={item.id}>
          <td className="font-semibold">{label(item)}</td>
          <td>{'routeId' in item ? <span className="whitespace-nowrap tabular-nums">
            {chinaTime(item.departureAt)}<small className="mt-1 block text-on-surface-variant">{item.capacity} 座{item.vehiclePlate && ' · ' + item.vehiclePlate}</small>
          </span> : 'stationIds' in item ? item.stationIds.map(stationName).join(' → ') : item.address || '—'}</td>
          <td><StatusBadge dot tone={!item.enabled ? 'neutral' : item.salesPaused || closed ? 'warn' : 'ok'}>{state}</StatusBadge></td>
          <td className="whitespace-nowrap tabular-nums">{item.version}</td>
          <td className="whitespace-nowrap"><div className="flex flex-wrap gap-1">
            <button className={actionLinkButton} disabled={busy || !!pending} onClick={() => edit(item)}>维护</button>
            {!('suspension' in item && item.suspension) &&
              <button className={actionLinkButton} disabled={busy || !!pending}
                onClick={() => void run(() => toggleEnabled(item))}>{item.enabled ? '停用' : '启用'}</button>}
            {'stationIds' in item && <>
              <button className={actionLinkButton} disabled={busy || !!pending} onClick={() => void run(() => toggleBooking(item))}>{item.publicBookingEnabled ? '关闭售票' : '开放售票'}</button>
              <Link className={actionLinkButton} to={'/admin/batch-schedules' + queryFor(item.id)}>去排班</Link>
              <Link className={actionLinkButton} to={'/admin/schedules' + queryFor(item.id)}>看班次</Link>
            </>}
            {(kind === 'stations' || kind === 'routes') && <button className={actionLinkButton + ' !text-error hover:!bg-error/10'}
              disabled={busy || !!pending} onClick={() => setDeleting(item.id)}>删除</button>}
            {kind === 'trips' && <>
              <button className={actionLinkButton} onClick={() => setDriverTrip(item.id)}>指定司机</button>
              <button className={actionLinkButton} onClick={() => setImpactTrip(item as Trip)}>影响与停运</button>
            </>}
          </div></td>
        </tr>;
      })}
    </BusinessTable>
    {form && <BusinessModal title={(form.id ? '维护' : '新增') + names[kind]} close={() => { if (!busy && !pending) setForm(undefined); }}>
      <form className="space-y-5" onSubmit={event => {
        event.preventDefault();
        void run(() => save(form.id, catalogPayload(kind, form, catalog), reason));
       }}>
        {kind !== 'trips' && <label className="block space-y-2 text-sm">{names[kind]}名称<input required className={field} value={form.name} onChange={event => change({ name: event.target.value })} /></label>}
        {kind === 'stations' && <>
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
        {kind === 'routes' && <>
          <fieldset className="space-y-3"><legend className="mb-2 text-sm font-semibold">沿途站点（按勾选顺序排列）</legend><div className="flex flex-wrap gap-3">{choices.map(id => <label key={id} className="flex items-center gap-2 rounded-lg border border-outline-variant px-3 py-2 text-sm"><input type="checkbox" checked={form.stationIds.includes(id)} onChange={event => chooseStation(id, event.target.checked)} />{stationName(id)}</label>)}</div><ol>{form.stationIds.map((id, index) => <li key={id} className="flex items-center gap-2">
            <span>{index + 1}. {stationName(id)}</span>
            <button type="button" className={actionLinkButton} disabled={!index} onClick={() => moveStation(index, -1)}>上移</button>
            <button type="button" className={actionLinkButton} disabled={index === form.stationIds.length - 1} onClick={() => moveStation(index, 1)}>下移</button>
            <button type="button" className={actionLinkButton} onClick={() => chooseStation(id, false)}>移除</button>
          </li>)}</ol></fieldset>
          <div className="space-y-3">{form.fares.map((fare, index) => <label key={fare.fromId + fare.toId} className="flex items-center justify-between gap-4 text-sm"><span>{stationName(fare.fromId)} → {stationName(fare.toId)}</span><input aria-label="区间票价（元）" className={field + ' max-w-40'} inputMode="decimal" placeholder="留空表示不售" value={fare.yuan} onChange={event => change({ fares: form.fares.map((value, n) => n === index ? { ...value, yuan: event.target.value } : value) })} /></label>)}</div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.publicBookingEnabled} onChange={event => change({ publicBookingEnabled: event.target.checked })} /><span>在小程序开放售票<small className="block text-on-surface-variant">勾选后，乘客才能在小程序购票。</small></span></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.hiddenFromPublic} onChange={event => change({ hiddenFromPublic: event.target.checked })} /><span>从公开线路中下架（保留历史订单）<small className="block text-on-surface-variant">在小程序公开列表隐藏，历史订单仍可查看。</small></span></label>
        </>}
        {kind === 'trips' && <>
          <label className="block space-y-2 text-sm">所属线路<select required className={field} value={form.routeId} disabled={!!form.id} onChange={event => change({ routeId: event.target.value, times: (catalog.routes.find(route => route.id === event.target.value)?.stationIds || []).map(stationId => ({ stationId, arrivalAt: '', departureAt: '' })) })}><option value="">选择线路</option>{form.routeId && catalog.archivedRouteNames?.[form.routeId] && <option disabled value={form.routeId}>{routeName(form.routeId)}</option>}{catalog.routes.map(route => <option key={route.id} value={route.id}>{route.name}</option>)}</select></label>
          <label className="block space-y-2 text-sm">在用车辆<select className={field} value={vehicles.find(v => v.plate === form.vehiclePlate)?.id || ''} onChange={e => {
            const vehicle = vehicles.find(v => v.id === e.target.value);
            change(vehicle ? { vehiclePlate: vehicle.plate, capacity: vehicle.seats } : { vehiclePlate: '' });
          }}><option value="">手动填写或暂不指定</option>{vehicles.map(v => <option key={v.id} value={v.id}>{v.plate} · {v.seats} 座</option>)}</select></label>
          <div className="grid gap-4 sm:grid-cols-2"><label className="block space-y-2 text-sm">座位容量<input required type="number" min="1" className={field} value={form.capacity} onChange={event => change({ capacity: Number(event.target.value) })} /></label><label className="block space-y-2 text-sm">车牌号<input className={field} value={form.vehiclePlate} onChange={event => change({ vehiclePlate: event.target.value })} /></label></div>
          {form.times.map((stop, index) => <fieldset key={stop.stationId} className="grid gap-3 sm:grid-cols-2"><legend className="mb-2 text-sm">{stationName(stop.stationId)}（北京时间）</legend>{(['arrivalAt', 'departureAt'] as const).filter(key => key === 'arrivalAt' ? index > 0 : index < form.times.length - 1).map(key => <label key={key} className="block space-y-2 text-sm">{key === 'arrivalAt' ? '到站' : '发车'}<input required type="datetime-local" className={field} value={stop[key]} onChange={event => change({ times: form.times.map((value, n) => n === index ? {
              ...value, [key]: event.target.value,
              ...(index === 0 ? { arrivalAt: event.target.value } : {}),
              ...(index === form.times.length - 1 || (key === 'arrivalAt' && (!value.departureAt || value.departureAt < event.target.value)) ? { departureAt: event.target.value } : {}),
            } : value) })} /></label>)}</fieldset>)}
        </>}
        <div className="flex flex-wrap gap-5">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.enabled} onChange={event => change({ enabled: event.target.checked })} />
            <span>启用{kind === 'routes' && <small className="block text-on-surface-variant">关闭后停止新排班，线路停用后才能删除。</small>}</span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.salesPaused} onChange={event => change({ salesPaused: event.target.checked })} />
            <span>暂停新售{kind === 'routes' && <small className="block text-on-surface-variant">保留线路展示，暂时停止新下单。</small>}</span>
          </label>
        </div>
        <label className="block space-y-2 text-sm">变更原因<input required className={field} value={reason} onChange={event => setReason(event.target.value)} /></label>
        {message && <StatusBanner tone={message.tone}>{message.text}</StatusBanner>}
        {pending ? <div className="flex flex-wrap gap-2">{lookupButton}{unlockButton}</div> :
          <button type="submit" className={primaryButton} disabled={busy}>保存</button>}
      </form>
    </BusinessModal>}
    {deleting && <StationDeleteModal key={deleting} kind={deleteKind} item={catalog[deleteKind].find(item => item.id === deleting)}
      api={api} storageKey={storageKey} pending={deleteEntry} close={() => setDeleting('')}
      clearPending={clearPending} persist={persist} finish={(notice, latest) => {
        applyCatalog(latest);
        setMessage({ tone: latest ? 'info' : 'error', text: notice });
        setDeleting('');
      }} />}
    {driverTrip && <BusinessModal title="指定核销司机与站点" close={() => setDriverTrip('')}><LongaoTripDriver tripId={driverTrip} csrf={me.csrfToken} /></BusinessModal>}
    {impactTrip && <BusinessModal title="班次影响与停运" close={() => setImpactTrip(undefined)}><TripImpact trip={impactTrip} updated={load} /></BusinessModal>}
  </>;
}
