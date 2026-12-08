import { CalendarCheck, Upload } from 'lucide-react';
import { ShuttleDialog } from './ShuttleDialog';
import CatalogImport from './CatalogImport';
import { localTime } from '@/lib/longao/catalog-form';
import ServiceCalendar from './ServiceCalendar';
import { localDay } from './bus-directory-labels';
import { routeLabel } from './bus-directory-labels';
import DepartureTimePicker from '@/components/DepartureTimePicker';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import { usePendingRequest } from './use-pending-request';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ApiError } from '@/lib/longao/staff-api';
import type { Catalog } from '@/lib/longao/types';
import { type BannerNotice, StatusBanner, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';

interface ScheduleInput {
  routeId: string;
  startDate: string;
  endDate: string;
  dates?: string[];
  departures: string[];
  capacity: number;
  vehiclePlate: string;
  stopOffsets: { stationId: string; arrivalMinutes: number; departureMinutes: number }[];
}
interface Preview {
  previewToken: string;
  createCount: number;
  existingCount: number;
  cutoffCount: number;
  conflictCount: number;
  candidates: { date: string; departureAt: string; arrivalAt: string; status: string; reason?: string }[];
}
interface Pending {
  firstDay?: string;
  key: string;
  body: ScheduleInput & { requestKey: string; previewToken: string; reason: string };
}

type Vehicle = { id: string; plate: string; seats: number; enabled: boolean };

function canSchedule(route: Catalog['routes'][number], catalog: Catalog) {
  return route.publicBookingEnabled !== false && !route.salesPaused && !route.hiddenFromPublic && (route.available ?? (route.enabled && !route.deleted && route.stationIds.length >= 2 &&
    route.stationIds.every(id => catalog.stations.some(s => s.id === id && s.enabled && !s.deleted))));
}

function increasingStops(stops: ScheduleInput['stopOffsets']) {
  return stops.every((stop, i) => stop.departureMinutes >= stop.arrivalMinutes &&
    (i === 0 || stop.arrivalMinutes > stops[i - 1].departureMinutes));
}

function routeDefaults(catalog: Catalog, routeId: string, vehicles: Vehicle[]) {
  const route = catalog.routes.find(route => route.id === routeId);
  const ids = route?.stationIds ?? [];
  const trips = catalog.trips.filter(trip => trip.routeId === routeId && trip.enabled && !trip.suspension && Number.isFinite(Date.parse(trip.departureAt)))
    .sort((a, b) => Date.parse(b.departureAt) - Date.parse(a.departureAt));
  const defaults = { routeId, capacity: 45, vehiclePlate: '', departures: [] as string[],
    stopOffsets: ids.map((stationId, i) => ({ stationId, arrivalMinutes: route?.travelMinutes?.[i] ?? 0, departureMinutes: route?.travelMinutes?.[i] ?? 0 })) };
  let latestDay = '';
  for (const trip of trips) {
    const local = new Date(Date.parse(trip.departureAt) + 8 * 3600000).toISOString();
    const day = local.slice(0, 10);
    if (latestDay && day !== latestDay) break;
    const times = trip.stopTimes;
    if (ids.length < 2 || times?.length !== ids.length || !times.every((time, i) => time.stationId === ids[i])) continue;
    const origin = Date.parse(times[0].departureAt);
    const offsets = times.map((stop, index) => {
      const arrivalMinutes = index === 0 ? 0 : Math.round((Date.parse(stop.arrivalAt) - origin) / 60000);
      const departureMinutes = index === times.length - 1 ? arrivalMinutes : Math.round((Date.parse(stop.departureAt) - origin) / 60000);
      return { stationId: stop.stationId, arrivalMinutes, departureMinutes };
    });
    if (!increasingStops(offsets) || !offsets.every(stop => stop.departureMinutes <= 1440) || offsets[offsets.length - 1].arrivalMinutes < 1) continue;
    if (!latestDay) {
      latestDay = day;
      if (!route?.travelMinutes) defaults.stopOffsets = offsets;
      defaults.capacity = Number.isInteger(trip.capacity) && trip.capacity >= 1 && trip.capacity <= 200 ? trip.capacity : 45;
      defaults.vehiclePlate = vehicles.find(v => v.enabled && v.plate === trip.vehiclePlate)?.plate || '';
    }
    defaults.departures.push(local.slice(11, 16));
  }
  defaults.departures = [...new Set(defaults.departures)].sort();
  return defaults;
}

function saleRules(catalog: Catalog) {
  const { presaleDays = 21, cutoffMinutes = 30, batchLimit = 126 } = catalog.saleSettings ?? {};
  return { presaleDays, cutoffMinutes, batchLimit };
}

function beijingDateAfter(days: number, now: number) {
  return new Date(now + (8 + days * 24) * 3600000).toISOString().slice(0, 10);
}

function arrivalExample(first: string | undefined, minutes: number, origin: string, terminal: string) {
  if (!first || minutes <= 0 || !origin || !terminal) return '';
  const [hour, minute] = first.split(':').map(Number);
  const arrival = hour * 60 + minute + minutes;
  const time = [Math.floor(arrival / 60) % 24, arrival % 60].map(n => String(n).padStart(2, '0')).join(':');
  return `示例：${first} ${origin}发车 → ${arrival >= 1440 ? '次日 ' : ''}${time} 到达${terminal}`;
}

export default function LongaoSchedule() {
  const { api, me } = useLongaoAuth();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const selectedDate = params.get('date') || '';
  const single = params.get('single') === '1';
  const [confirming, setConfirming] = useState(false);
  const revision = useRef(0);
  const writing = useRef(false);
  const initialRoute = params.get('routeId') || '';
  const [catalog, setCatalog] = useState<Catalog>({ routes: [], trips: [], stations: [] });
  const [ready, setReady] = useState(false);
  const [fleetFailed, setFleetFailed] = useState(false);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [input, setInput] = useState<ScheduleInput>({ routeId: '', startDate: '', endDate: '', departures: [], capacity: 45, vehiclePlate: '', stopOffsets: [] });
  const [reason, setReason] = useState('日常批量排班');
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<BannerNotice>();
  const storage = 'longao.web.schedule.' + me.principal.staffId;
  const { pending, persist, clear, isCurrent } = usePendingRequest<Pending>(storage, entry => entry.key);
  const load = useCallback(async () => {
    const [directory, fleet] = await Promise.all([
      api.request<Catalog>('/admin/catalog'),
      api.request<{ items: Vehicle[] }>('/admin/fleet').catch(() => null),
    ]);
    setCatalog(directory);
    setFleetFailed(!fleet);
    const items = fleet?.items ?? [];
    setVehicles(items);
    return { directory, fleet: items };
  }, [api]);
  const selectRoute = useCallback((routeId: string, directory: Catalog, fleet: Vehicle[]) => {
    const validRoute = directory.routes.find(route => route.id === routeId && canSchedule(route, directory));
    const defaults = routeDefaults(directory, validRoute?.id ?? '', fleet);
    setInput(old => {
      const dates = old.dates ?? (selectedDate >= localDay() ? [selectedDate] : []);
      const departures = single ? [] : defaults.departures.length ? defaults.departures : ['07:30', '10:00'];
      return { ...old, ...defaults, departures, dates, startDate: dates[0] ?? '', endDate: dates.at(-1) ?? '' };
    });
    revision.current++;
    setPreview(undefined);
  }, [selectedDate, single]);
  useEffect(() => {
    let active = true;
    setReady(false);
    void load().then(({ directory, fleet }) => {
      if (!active) return;
      selectRoute(initialRoute || directory.routes.find(r => canSchedule(r, directory))?.id || '', directory, fleet);
      setReady(true);
      if (initialRoute && !directory.routes.some(route => route.id === initialRoute && canSchedule(route, directory))) {
        setMessage({ tone: 'error', text: '该线路当前不可排班，请重新选择可用线路。' });
      }
    }).catch(err => { if (active) setMessage({ tone: 'error', text: err.message }); });
    return () => { active = false; };
  }, [load, initialRoute, selectRoute]);
  function change(patch: Partial<ScheduleInput>) {
    revision.current++;
    setConfirming(false);
    setInput(old => ({ ...old, ...patch }));
    setPreview(undefined);
  }
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setMessage(undefined);
    try { await work(); } catch (err) { setMessage({ tone: 'error', text: err instanceof Error ? err.message : '操作未完成' }); }
    finally { setBusy(false); }
  }
  function openTrips(routeId: string, date: string) {
    navigate('/admin/schedules?' + new URLSearchParams({ routeId, date }));
  }
  async function publish(entry: Pending) {
    try {
      const result = await api.request<{ createdTripIds: string[]; existingTripIds: string[]; skippedCount: number }>(
        '/admin/catalog/schedule/publish', 'POST', entry.body, entry.key,
      );
      if (!clear(entry)) return;
      setPreview(undefined);
      setConfirming(false);
      if (result.createdTripIds.length) openTrips(entry.body.routeId, entry.firstDay || entry.body.dates?.[0] || entry.body.startDate);
      else setMessage({ tone: 'info', text: '本批没有可新增的班次，请重新预览。' });
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408) {
        if (!clear(entry)) return;
        setPreview(undefined);
      }
      throw err;
    }
  }
  const now = Date.now();
  const today = beijingDateAfter(0, now);
  const { presaleDays, cutoffMinutes, batchLimit } = saleRules(catalog);


  const plannedCount = input.startDate && input.endDate >= input.startDate && input.departures.length
    ? (input.dates?.length ?? ((Date.parse(input.endDate) - Date.parse(input.startDate)) / 86400000 + 1)) * input.departures.length
    : 0;
  const overLimit = plannedCount > batchLimit;
  const stops = input.stopOffsets;
  const stationName = (id?: string) => catalog.stations.find(station => station.id === id)?.name || '';
  const last = stops[stops.length - 1];
  const [previewError, setPreviewError] = useState('');
  useEffect(() => {
    setPreviewError('');
    if (pending || !input.routeId || !input.dates?.length || !input.departures.length ||
        overLimit || !last?.arrivalMinutes || !increasingStops(input.stopOffsets)) return;
    let current = true;
    const generation = revision.current;
    const timer = window.setTimeout(() => {
      api.request<Preview>('/admin/catalog/schedule/preview', 'POST', input)
        .then(result => { if (current && generation === revision.current) setPreview(result); })
        .catch(error => { if (current && generation === revision.current) setPreviewError(error instanceof Error ? error.message : '预览失败，请重试'); });
    }, 300);
    return () => { current = false; window.clearTimeout(timer); };
  }, [api, input, last?.arrivalMinutes, overLimit, pending]);
  const example = arrivalExample(input.departures[0], last?.arrivalMinutes || 0, stationName(stops[0]?.stationId), stationName(last?.stationId));
  if (params.get('view') === 'import') return <div className="shuttle-view"><CatalogImport kind="trips" catalog={catalog} ready={ready}
    loadError={message?.tone === 'error' ? message.text : undefined}
    reload={async () => { await load(); setReady(true); }} back={() => { const next = new URLSearchParams(params); next.delete('view'); setParams(next); }} parent="批量排班" /></div>;
  return <div className="shuttle-view">
    <header className="titlebar"><div><h1>批量排班</h1><p>在日历上点选发车日，为选中的日期安排一个或多个发车时刻。</p></div>
      <button onClick={() => { const next = new URLSearchParams(params); next.set('view','import'); setParams(next); }}><Upload />从 Excel 导入</button></header>
    {message && <StatusBanner tone={message.tone} className="mb-5">{message.text}</StatusBanner>}
    {pending && <section className={panel + ' mb-6'}>
      <p>上一批发布结果待核对。放弃核对将解锁操作并刷新线路和车辆，请重新预览后发布。</p>
      <div className="mt-3 flex flex-wrap gap-3">
        <button className={secondaryButton} disabled={busy} onClick={() => void run(async () => {
          try {
            await api.request('/admin/catalog/schedule/results/' + pending.key);
            if (!clear(pending)) return;
            setPreview(undefined);
            openTrips(pending.body.routeId, pending.firstDay || pending.body.dates?.[0] || pending.body.startDate);
            setMessage({ tone: 'info', text: '原批次已发布，请到班次管理查看。' });
          } catch (err) {
            if (!isCurrent(pending)) return;
            if (!(err instanceof ApiError) || err.status !== 404) throw err;
            await publish(pending);
          }
        })}>核对原批次</button>
        <button className={secondaryButton} disabled={busy} onClick={() => {
          clear();
          setPreview(undefined);
          void run(async () => {
            await load();
            setMessage({ tone: 'info', text: '已解锁，可重新预览后发布。' });
          });
        }}>放弃并解锁</button>
      </div>
    </section>}
    <div className="batchgrid"><form id="shuttle-schedule" className="panel" onSubmit={event => {
      event.preventDefault();
      if (busy || pending || overLimit) return;
      void run(async () => {
        if (input.startDate < today || input.startDate > input.endDate)
          throw new Error('请选择有效的未来排班日期。');
        if (!input.dates?.length) throw new Error('请选择排班日期。');
        if (!input.departures.length) throw new Error('请至少选一个发车时刻。');
        if (!last || last.arrivalMinutes < 1) throw new Error('请填写全程车程，至少 1 分钟。');
        setPreview(undefined);
        if (!increasingStops(stops)) throw new Error('下一站到达须晚于上一站发车。');
        const generation = ++revision.current;
        const value = await api.request<Preview>('/admin/catalog/schedule/preview', 'POST', input);
        if (generation === revision.current) setPreview(value);
      });
    }}>
      <header className="panelhead"><h2>排班画板</h2></header><fieldset disabled={!ready || busy || !!pending}>
        <div className="section"><label><b>运营线路 </b><select aria-label="运营线路" required value={input.routeId} onChange={e => {
          setMessage(undefined); selectRoute(e.target.value, catalog, vehicles);
        }}><option value="">请选择线路</option>{catalog.routes.filter(r => canSchedule(r, catalog)).map(r =>
          <option key={r.id} value={r.id}>{routeLabel(r, catalog)}</option>)}</select></label></div>
        <div className="section"><ServiceCalendar multiple initialMonth={selectedDate >= today ? selectedDate : undefined} dates={input.dates ?? []}
          onChange={dates => change({ dates, startDate: dates[0] ?? '', endDate: dates.at(-1) ?? '' })} /></div>
        <DepartureTimePicker key={input.routeId} times={input.departures} onChange={departures => change({ departures })} />
        <div className="section between"><b>单班座位</b><label><input required aria-label="单班座位" type="number" min="1" max="200"
          value={input.capacity || ''} onChange={e => change({ capacity: Number(e.target.value) })} /> 座</label></div>
        <details className="section plan-options" open={last && !last.arrivalMinutes || undefined}><summary>车辆与行程设置</summary>
        <label className="minirow">车辆<select value={input.vehiclePlate} onChange={e => {
          const vehicle = vehicles.find(v => v.plate === e.target.value);
          change({ vehiclePlate: e.target.value, ...(vehicle ? { capacity: vehicle.seats } : {}) });
        }}><option value="">待调度</option>{vehicles.filter(v => v.enabled).map(v => <option key={v.id || v.plate} value={v.plate}>{v.plate} · {v.seats} 座</option>)}</select></label>
        {fleetFailed && <small role="status">车队读取失败，可暂不指定车辆。</small>}
        <details className="sh-offsets" open={!!last && last.arrivalMinutes < 1 || undefined}><summary>逐站行程时间</summary>
        {stops.map((stop, index) => {
          const name = stationName(stop.stationId);
          if (index === 0) return <p key={stop.stationId} className="text-sm">始发站 · {name}（按发车时刻准点发车）</p>;
          const terminal = index === stops.length - 1;
          const hours = Math.floor(stop.arrivalMinutes / 60);
          const minutes = stop.arrivalMinutes % 60;
          const dwell = stop.departureMinutes - stop.arrivalMinutes;
          function update(arrival: number, stay: number) {
            change({ stopOffsets: stops.map((value, i) => i === index
              ? { ...value, arrivalMinutes: arrival, departureMinutes: Math.min(1440, arrival + (terminal ? 0 : stay)) }
              : value) });
          }
          function numberField(label: string, value: number, max: number, set: (n: number) => void) {
            return <label className="flex items-center gap-2 text-sm">
              <input required className={field + ' max-w-20'} type="number" min="0" max={max} step="1" value={value}
                onChange={event => set(Math.min(max, Math.max(0, Math.trunc(Number(event.target.value) || 0))))} />{label}
            </label>;
          }
          return <fieldset key={stop.stationId} className="rounded-lg border p-4">
            <legend className="px-1 text-sm font-semibold">{terminal ? '终点站' : '经停站'} · {name}</legend>
            <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
              <fieldset>
                <legend className="mb-2 text-sm">{terminal ? '全程车程' : '距始发到达耗时'}</legend>
                <div className="flex flex-wrap gap-3">
                  {numberField('小时', hours, 24, n => update(Math.min(1440, n * 60 + minutes), dwell))}
                  {numberField('分钟', minutes, hours === 24 ? 0 : 59, n => update(hours * 60 + n, dwell))}
                </div>
              </fieldset>
              {terminal && stops.length === 2 && <div className="flex flex-wrap gap-2">{[1, 2, 3, 4, 5].map(h => <button
                key={h} type="button" aria-pressed={stop.arrivalMinutes === h * 60} className={stop.arrivalMinutes === h * 60 ? primaryButton : secondaryButton}
                onClick={() => update(h * 60, 0)}>{h}小时</button>)}</div>}
              {!terminal && numberField('本站停靠（分钟）', dwell, 1440 - stop.arrivalMinutes, n => update(stop.arrivalMinutes, n))}
            </div>
          </fieldset>;
        })}
        </details>
        {example && <p aria-live="polite" className="text-sm font-medium">{example}</p>}
        <details><summary className="cursor-pointer text-sm">发布设置</summary>    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      <span>当前售票规则：预售 {presaleDays} 天 · 提前 {cutoffMinutes} 分钟停售 · 单次上限 {batchLimit} 班</span>
      <Link className="text-primary underline" to="/admin/rules">调整规则</Link>
    </div>

          <label className="mt-2 block space-y-2 text-sm">发布原因<input required maxLength={200} className={field} value={reason} onChange={event => setReason(event.target.value)} /></label>
        </details>
        <div className="flex flex-wrap items-center gap-3">
          <button className={primaryButton} disabled={overLimit}>预览排班</button>
          <span aria-live="polite" className="text-sm">预计 {plannedCount} 班 / 上限 {batchLimit} 班</span>
        </div>
        {overLimit && <StatusBanner tone="error">超出单次排班上限，请缩短日期、减少发车时刻，或前往售票规则调整上限。</StatusBanner>}
      </details></fieldset>
    </form>
    <section className="panel"><header className="panelhead"><h2>生成预览</h2><span className="pill blue">待确认</span></header>
      <div className="metrics"><div><small>选中日期</small><b>{input.dates?.length ?? 0} 天</b></div>
        <div><small>可生成</small><b>{preview?.createCount ?? 0} 班</b></div><div><small>将跳过</small>
        <b>{preview ? preview.candidates.filter(row => row.status !== 'CREATE').length : 0} 班</b></div></div>
      <div className="padded"><div className="scrollarea">{preview?.candidates.map(row => <div className="fareline summary-row" key={row.departureAt}>
        <time>{row.date} <b>{localTime(row.departureAt).slice(11)}</b></time><span className={'pill ' + (row.status === 'CREATE' ? 'live' : 'draft')}>
          {{ CREATE: '可生成', EXISTS: '已有同线路同时刻班次', CUTOFF: '已到截售时间', CONFLICT: row.reason || '行程冲突' }[row.status]}</span></div>)}
        {!preview && <p className="empty" role="status">{previewError || (overLimit ? '超出单次排班上限' : !plannedCount ? '待选择日期和时刻' :
          !last?.arrivalMinutes || !increasingStops(stops) ? '请在车辆与行程设置中完善逐站时间' : '正在校验排班…')}</p>}</div></div>
      <div className="actions"><button className="primary wide" disabled={busy || !!pending || !preview?.createCount || !reason.trim()}
        onClick={() => setConfirming(true)}><CalendarCheck />生成并开售 {preview?.createCount ?? 0} 班</button></div>
    </section></div>
    {confirming && preview && <ShuttleDialog title="确认生成并开售" close={() => setConfirming(false)} footer={<>
      <button onClick={() => setConfirming(false)}>返回</button><button className="primary" disabled={busy || !!pending} onClick={() => {
        if (writing.current) return;
        writing.current = true;
        setConfirming(false);
        void run(async () => {
          const key = crypto.randomUUID();
          const entry = { key, firstDay: preview.candidates.find(c => c.status === 'CREATE')?.date,
            body: { ...input, requestKey: key, previewToken: preview.previewToken, reason: reason.trim() } };
          persist(entry);
          try { await publish(entry); } finally { writing.current = false; }
        });
      }}>确认开售</button></>}><p className="note">将新增 {preview.createCount} 班，每班 {input.capacity} 座。另有 {preview.candidates.length - preview.createCount} 班跳过。</p></ShuttleDialog>}
  </div>;
}
