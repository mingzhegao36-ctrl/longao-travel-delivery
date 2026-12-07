import DepartureTimePicker from '@/components/DepartureTimePicker';
import { Link, useSearchParams } from 'react-router-dom';
import { usePendingRequest } from './use-pending-request';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ApiError } from '@/lib/longao/staff-api';
import type { Catalog } from '@/lib/longao/types';
import { chinaTime } from '@/lib/longao/types';
import { type BannerNotice, StatusBanner, StatusBadge, BusinessHeading, BusinessTable, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';

interface ScheduleInput {
  routeId: string;
  startDate: string;
  endDate: string;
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
  candidates: { date: string; departureAt: string; arrivalAt: string; status: string }[];
}
interface Pending {
  key: string;
  body: ScheduleInput & { requestKey: string; previewToken: string; reason: string };
}

type Vehicle = { id: string; plate: string; seats: number; enabled: boolean };

function canSchedule(route: Catalog['routes'][number], catalog: Catalog) {
  return route.available ?? (route.enabled && !route.deleted && route.stationIds.length >= 2 &&
    route.stationIds.every(id => catalog.stations.some(s => s.id === id && s.enabled && !s.deleted)));
}

function increasingStops(stops: ScheduleInput['stopOffsets']) {
  return stops.every((stop, i) => stop.departureMinutes >= stop.arrivalMinutes &&
    (i === 0 || stop.arrivalMinutes > stops[i - 1].departureMinutes));
}

function routeDefaults(catalog: Catalog, routeId: string, vehicles: Vehicle[]) {
  const ids = catalog.routes.find(route => route.id === routeId)?.stationIds || [];
  const trips = catalog.trips.filter(trip => trip.routeId === routeId && trip.enabled && !trip.suspension && Number.isFinite(Date.parse(trip.departureAt)))
    .sort((a, b) => Date.parse(b.departureAt) - Date.parse(a.departureAt));
  const defaults = { routeId, capacity: 45, vehiclePlate: '', departures: [] as string[],
    stopOffsets: ids.map(stationId => ({ stationId, arrivalMinutes: 0, departureMinutes: 0 })) };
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
      defaults.stopOffsets = offsets;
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
  const [params] = useSearchParams();
  const initialRoute = params.get('routeId') || '';
  const [publishedRoute, setPublishedRoute] = useState('');
  const [catalog, setCatalog] = useState<Catalog>({ routes: [], trips: [], stations: [] });
  const [fleetFailed, setFleetFailed] = useState(false);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [input, setInput] = useState<ScheduleInput>({ routeId: '', startDate: '', endDate: '', departures: [], capacity: 45, vehiclePlate: '', stopOffsets: [] });
  const [reused, setReused] = useState(false);
  const previewSection = useRef<HTMLElement>(null);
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
    const now = Date.now();
    setInput(old => ({ ...old, ...defaults, ...(!old.startDate && !old.endDate && routeId
      ? { startDate: beijingDateAfter(0, now), endDate: beijingDateAfter(Math.min(7, saleRules(directory).presaleDays) - 1, now) } : {}) }));
    setReused(defaults.departures.length > 0);
    setPreview(undefined);
  }, []);
  useEffect(() => {
    if (preview) previewSection.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [preview]);
  useEffect(() => {
    let active = true;
    void load().then(({ directory, fleet }) => {
      if (!active || !initialRoute) return;
      selectRoute(initialRoute, directory, fleet);
      if (!directory.routes.some(route => route.id === initialRoute && canSchedule(route, directory))) {
        setMessage({ tone: 'error', text: '该线路当前不可排班，请重新选择可用线路。' });
      }
    }).catch(err => { if (active) setMessage({ tone: 'error', text: err.message }); });
    return () => { active = false; };
  }, [load, initialRoute, selectRoute]);
  function change(patch: Partial<ScheduleInput>) {
    setInput(old => ({ ...old, ...patch }));
    setPreview(undefined);
  }
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setPublishedRoute('');
    setMessage(undefined);
    try { await work(); } catch (err) { setMessage({ tone: 'error', text: err instanceof Error ? err.message : '操作未完成' }); }
    finally { setBusy(false); }
  }
  async function publish(entry: Pending) {
    try {
      const result = await api.request<{ createdTripIds: string[]; existingTripIds: string[]; skippedCount: number }>(
        '/admin/catalog/schedule/publish', 'POST', entry.body, entry.key,
      );
      if (!clear(entry)) return;
      setPreview(undefined);
      setPublishedRoute(entry.body.routeId);
      setMessage({ tone: 'info', text: `已发布 ${result.createdTripIds.length} 个班次，已有 ${result.existingTripIds.length} 个，跳过 ${result.skippedCount} 个。小程序可按售票规则查询。` });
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
  const lastDate = beijingDateAfter(presaleDays - 1, now);
  const ranges = [...[7, 14, 21].filter(days => days < presaleDays), presaleDays];
  const plannedCount = input.startDate && input.endDate >= input.startDate && input.departures.length
    ? ((Date.parse(input.endDate) - Date.parse(input.startDate)) / 86400000 + 1) * input.departures.length
    : 0;
  const overLimit = plannedCount > batchLimit;
  const stops = input.stopOffsets;
  const stationName = (id?: string) => catalog.stations.find(station => station.id === id)?.name || '';
  const last = stops[stops.length - 1];
  const example = arrivalExample(input.departures[0], last?.arrivalMinutes || 0, stationName(stops[0]?.stationId), stationName(last?.stationId));
  return <>
    <BusinessHeading title="批量排班" description="选线路、定日期和发车时间，系统按车程自动生成全部班次。" />
    {message && <StatusBanner tone={message.tone} className="mb-5">{message.text}{publishedRoute && <Link className="ml-2 underline" to={'/admin/schedules?routeId=' + encodeURIComponent(publishedRoute)}>去班次管理查看</Link>}</StatusBanner>}
    {pending && <section className={panel + ' mb-6'}>
      <p>上一批发布结果待核对。放弃核对将解锁操作并刷新线路和车辆，请重新预览后发布。</p>
      <div className="mt-3 flex flex-wrap gap-3">
        <button className={secondaryButton} disabled={busy} onClick={() => void run(async () => {
          try {
            await api.request('/admin/catalog/schedule/results/' + pending.key);
            if (!clear(pending)) return;
            setPreview(undefined);
            setPublishedRoute(pending.body.routeId);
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
    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      <span>当前售票规则：预售 {presaleDays} 天 · 提前 {cutoffMinutes} 分钟停售 · 单次上限 {batchLimit} 班</span>
      <Link className="text-primary underline" to="/admin/rules">调整规则</Link>
    </div>
    <form className={panel + ' mb-6 space-y-5'} onSubmit={event => {
      event.preventDefault();
      if (busy || pending || overLimit) return;
      void run(async () => {
        if (input.startDate < today || input.endDate > lastDate || input.startDate > input.endDate)
          throw new Error('请选择预售期内有效的起止日期。');
        if (!input.departures.length) throw new Error('请至少选一个发车时刻。');
        if (!last || last.arrivalMinutes < 1) throw new Error('请填写全程车程，至少 1 分钟。');
        setPreview(undefined);
        if (!increasingStops(stops)) throw new Error('下一站到达须晚于上一站发车。');
        setPreview(await api.request<Preview>('/admin/catalog/schedule/preview', 'POST', input));
      });
    }}>
      <fieldset disabled={busy || !!pending} className="space-y-5">
        <label className="block space-y-2 text-sm">线路<select required className={field} value={input.routeId} onChange={event => {
          setMessage(undefined);
          selectRoute(event.target.value, catalog, vehicles);
        }}><option value="">请选择线路</option>{catalog.routes.filter(route => canSchedule(route, catalog)).map(route => <option key={route.id} value={route.id}>{route.name}</option>)}</select></label>
        {reused && <p role="status" className="text-sm text-on-surface-variant">已带入该线路最近排班配置，可直接微调后预览。</p>}
        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold">排班日期</legend>
          <div className="flex flex-wrap gap-2">{ranges.map(days => {
            const endDate = beijingDateAfter(days - 1, now);
            const active = input.startDate === today && input.endDate === endDate;
            return <button type="button" key={days} aria-pressed={active} className={active ? primaryButton : secondaryButton}
              onClick={() => change({ startDate: today, endDate })}>未来 {days} 天{days === presaleDays ? '（满预售期）' : ''}</button>;
          })}</div>
          <div className="flex flex-wrap gap-3">{(['startDate', 'endDate'] as const).map(key => <label key={key} className="text-sm">{key === 'startDate' ? '开始日期' : '结束日期'}<input required type="date" min={today} max={lastDate} className={field} value={input[key]} onChange={event => change({ [key]: event.target.value })} /></label>)}</div>
        </fieldset>
        <DepartureTimePicker key={input.routeId} times={input.departures} onChange={departures => change({ departures })} />
        <div className="grid max-w-xl grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-3">
          <label className="block space-y-2 text-sm">车辆<select className={field} value={input.vehiclePlate} onChange={event => {
            const vehicle = vehicles.find(item => item.plate === event.target.value);
            change({ vehiclePlate: event.target.value, ...(vehicle ? { capacity: vehicle.seats } : {}) });
          }}><option value="">暂不指定车辆</option>{vehicles.filter(item => item.enabled).map(item => <option key={item.id} value={item.plate}>{item.plate} · {item.seats} 座</option>)}</select>{fleetFailed && <small role="status">车队读取失败，可暂不指定车辆。</small>}</label>
          <label className="block space-y-2 text-sm">计划座位<input required type="number" min="1" max="200" className={field} value={input.capacity} onChange={event => change({ capacity: Number(event.target.value) })} /></label>
        </div>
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
        {example && <p aria-live="polite" className="text-sm font-medium">{example}</p>}
        <details><summary className="cursor-pointer text-sm">更多选项 · 发布原因：{reason}</summary>
          <label className="mt-2 block space-y-2 text-sm">发布原因<input required maxLength={200} className={field} value={reason} onChange={event => setReason(event.target.value)} /></label>
        </details>
        <div className="flex flex-wrap items-center gap-3">
          <button className={primaryButton} disabled={overLimit}>预览排班</button>
          <span aria-live="polite" className="text-sm">预计 {plannedCount} 班 / 上限 {batchLimit} 班</span>
        </div>
        {overLimit && <StatusBanner tone="error">超出单次排班上限，请缩短日期、减少发车时刻，或前往售票规则调整上限。</StatusBanner>}
      </fieldset>
    </form>
    {preview && <section ref={previewSection} className="scroll-mt-4 space-y-5">
      <p>待新增 {preview.createCount} 个 · 已有 {preview.existingCount} 个 · 已停售 {preview.cutoffCount} 个。发布时将重新检查车辆、容量和时段冲突。</p>
      <BusinessTable headings={['发车时间', '到达时间', '处理结果']}>
        {preview.candidates.map(row => <tr key={row.departureAt}><td className="whitespace-nowrap tabular-nums">{chinaTime(row.departureAt)}</td><td className="whitespace-nowrap tabular-nums">{chinaTime(row.arrivalAt)}</td><td><StatusBadge tone={row.status === 'CREATE' ? 'info' : row.status === 'CUTOFF' ? 'warn' : 'neutral'}>{{ CREATE: '待新增', EXISTS: '已存在', CUTOFF: '已停售，跳过' }[row.status] || row.status}</StatusBadge></td></tr>)}
      </BusinessTable>
      <button className={primaryButton} disabled={busy || !!pending || !preview.createCount || !reason.trim()} onClick={() => void run(async () => {
        const key = crypto.randomUUID();
        const entry = { key, body: { ...input, requestKey: key, previewToken: preview.previewToken, reason: reason.trim() } };
        persist(entry);
        await publish(entry);
      })}>确认发布这 {preview.createCount} 个班次</button>
    </section>}
  </>;
}
