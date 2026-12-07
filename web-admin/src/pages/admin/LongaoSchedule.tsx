import { usePendingRequest } from './use-pending-request';
import { useCallback, useEffect, useState } from 'react';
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

function offsetDuration(minutes: number) {
  if (minutes === 0) return '0 分钟';
  if (!Number.isInteger(minutes) || minutes < 0) return '';
  if (minutes < 60) return `约 ${minutes} 分钟`;
  const remainder = minutes % 60;
  return `约 ${Math.floor(minutes / 60)} 小时` + (remainder ? ` ${remainder} 分` : '');
}

export default function LongaoSchedule() {
  const { api, me } = useLongaoAuth();
  const [catalog, setCatalog] = useState<Catalog>({ routes: [], trips: [], stations: [] });
  const [vehicles, setVehicles] = useState<{ id: string; plate: string; seats: number; enabled: boolean }[]>([]);
  const [input, setInput] = useState<ScheduleInput>({ routeId: '', startDate: '', endDate: '', departures: [], capacity: 1, vehiclePlate: '', stopOffsets: [] });
  const [clocks, setClocks] = useState('');
  const [reason, setReason] = useState('日常批量排班');
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<BannerNotice>();
  const storage = 'longao.web.schedule.' + me.principal.staffId;
  const { pending, persist, clear, isCurrent } = usePendingRequest<Pending>(storage, entry => entry.key);
  const load = useCallback(async () => {
    const [directory, fleet] = await Promise.all([
      api.request<Catalog>('/admin/catalog'),
      api.request<{ items: typeof vehicles }>('/admin/fleet'),
    ]);
    setCatalog(directory);
    setVehicles(fleet.items);
  }, [api]);
  useEffect(() => { void load().catch(err => setMessage({ tone: 'error', text: err.message })); }, [load]);
  function change(patch: Partial<ScheduleInput>) {
    setInput(old => ({ ...old, ...patch }));
    setPreview(undefined);
  }
  async function run(work: () => Promise<void>) {
    setBusy(true);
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
      setMessage({ tone: 'info', text: `已发布 ${result.createdTripIds.length} 个班次，已有 ${result.existingTripIds.length} 个，跳过 ${result.skippedCount} 个。小程序可按售票规则查询。` });
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        if (!clear(entry)) return;
        setPreview(undefined);
      }
      throw err;
    }
  }
  return <>
    <BusinessHeading title="批量排班" description="按日期范围发布班次；到发偏移以每个发车时刻为起点，单位为分钟，支持跨日。" />
    {message && <StatusBanner tone={message.tone} className="mb-5">{message.text}</StatusBanner>}
    {pending && <section className={panel + ' mb-6'}>
      <p>上一批发布结果待核对。放弃核对将解锁操作并刷新线路和车辆，请重新预览后发布。</p>
      <div className="mt-3 flex flex-wrap gap-3">
        <button className={secondaryButton} disabled={busy} onClick={() => void run(async () => {
          try {
            await api.request('/admin/catalog/schedule/results/' + pending.key);
            if (!clear(pending)) return;
            setPreview(undefined);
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
    <form className={panel + ' mb-6 space-y-5'} onSubmit={event => {
      event.preventDefault();
      void run(async () => {
        const departures = [...new Set(clocks.split(/[\s,，]+/).filter(Boolean))];
        const body = { ...input, departures };
        setPreview(undefined);
        setPreview(await api.request<Preview>('/admin/catalog/schedule/preview', 'POST', body));
        setInput(body);
      });
    }}>
      <fieldset disabled={busy || !!pending} className="space-y-5">
        <label className="block space-y-2 text-sm">线路<select required className={field} value={input.routeId} onChange={event => {
          const route = catalog.routes.find(item => item.id === event.target.value);
          change({ routeId: event.target.value, stopOffsets: (route?.stationIds || []).map(stationId => ({ stationId, arrivalMinutes: 0, departureMinutes: 0 })) });
        }}><option value="">请选择线路</option>{catalog.routes.filter(route => route.enabled).map(route => <option key={route.id} value={route.id}>{route.name}</option>)}</select></label>
        <div className="grid gap-4 sm:grid-cols-2">{(['startDate', 'endDate'] as const).map(key => <label key={key} className="block space-y-2 text-sm">{key === 'startDate' ? '开始日期' : '结束日期'}<input required type="date" className={field} value={input[key]} onChange={event => change({ [key]: event.target.value })} /></label>)}</div>
        <label className="block space-y-2 text-sm">每天发车时刻（北京时间，多个时刻以逗号分开）<input required className={field} placeholder="例如 08:00, 14:30" value={clocks} onChange={event => { setClocks(event.target.value); setPreview(undefined); }} /></label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-2 text-sm">车辆<select className={field} value={input.vehiclePlate} onChange={event => {
            const vehicle = vehicles.find(item => item.plate === event.target.value);
            change({ vehiclePlate: event.target.value, ...(vehicle ? { capacity: vehicle.seats } : {}) });
          }}><option value="">暂不指定车辆</option>{vehicles.filter(item => item.enabled).map(item => <option key={item.id} value={item.plate}>{item.plate} · {item.seats} 座</option>)}</select></label>
          <label className="block space-y-2 text-sm">计划座位<input required type="number" min="1" max="200" className={field} value={input.capacity} onChange={event => change({ capacity: Number(event.target.value) })} /></label>
        </div>
        {input.stopOffsets.map((stop, index) => <fieldset key={stop.stationId} className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold">{catalog.stations.find(item => item.id === stop.stationId)?.name}</legend>
          {(['arrivalMinutes', 'departureMinutes'] as const).map(key => <label key={key} className="block space-y-2 text-sm">{key === 'arrivalMinutes' ? '到站偏移（分钟）' : '发车偏移（分钟）'}<input required className={field} type="number" min="0" max="1440" disabled={index === 0 || (key === 'departureMinutes' && index === input.stopOffsets.length - 1)} value={stop[key]} onChange={event => change({ stopOffsets: input.stopOffsets.map((value, n) => n === index ? {
            ...value, [key]: Number(event.target.value), ...(index === input.stopOffsets.length - 1 ? { departureMinutes: Number(event.target.value) } : {}),
          } : value) })} />
            {index > 0 && <small className="block text-on-surface-variant">{offsetDuration(stop[key])}</small>}
          </label>)}
        </fieldset>)}
        <label className="block space-y-2 text-sm">发布原因<input required maxLength={200} className={field} value={reason} onChange={event => { setReason(event.target.value); setPreview(undefined); }} /></label>
        <button className={primaryButton}>预览排班结果</button>
      </fieldset>
    </form>
    {preview && <section className="space-y-5">
      <p>待新增 {preview.createCount} 个 · 已有 {preview.existingCount} 个 · 已停售 {preview.cutoffCount} 个。发布时将重新检查车辆、容量和时段冲突。</p>
      <BusinessTable headings={['发车时间', '到达时间', '处理结果']}>
        {preview.candidates.map(row => <tr key={row.departureAt}><td className="whitespace-nowrap tabular-nums">{chinaTime(row.departureAt)}</td><td className="whitespace-nowrap tabular-nums">{chinaTime(row.arrivalAt)}</td><td><StatusBadge tone={row.status === 'CREATE' ? 'info' : row.status === 'CUTOFF' ? 'warn' : 'neutral'}>{{ CREATE: '待新增', EXISTS: '已存在', CUTOFF: '已停售，跳过' }[row.status] || row.status}</StatusBadge></td></tr>)}
      </BusinessTable>
      <button className={primaryButton} disabled={busy || !!pending || !preview.createCount} onClick={() => void run(async () => {
        const key = crypto.randomUUID();
        const entry = { key, body: { ...input, requestKey: key, previewToken: preview.previewToken, reason: reason.trim() } };
        persist(entry);
        await publish(entry);
      })}>确认发布这批班次</button>
    </section>}
  </>;
}
