import { usePendingRequest } from './use-pending-request';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ApiError } from '@/lib/longao/staff-api';
import { chinaTime } from '@/lib/longao/types';
import { type BannerNotice, StatusBanner, StatusBadge, actionLinkButton, BusinessHeading, BusinessModal, BusinessTable, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';

interface Vehicle {
  id?: string;
  version: number;
  plate: string;
  name: string;
  seats: number;
  mileage: number;
  enabled: boolean;
  notes: string;
  blocks: { startAt: string; endAt: string; reason: string }[];
}
interface History { sequence: string; at: string; vehicle: Vehicle }
interface Pending { key: string; body: { remove?: true; id?: string; item: Vehicle; reason: string } }
const fresh = (): Vehicle => ({ version: 0, plate: '', name: '', seats: 30, mileage: 0, enabled: true, notes: '', blocks: [] });
const localTime = (iso: string) => iso ? new Date(Date.parse(iso) + 28800000).toISOString().slice(0, 16) : '';

export default function ManageFleet() {
  const { api, me } = useLongaoAuth();
  const storage = 'longao-fleet-pending:' + me.principal.staffId;
  const [rows, setRows] = useState<Vehicle[]>([]);
  const [filter, setFilter] = useState('');
  const [form, setForm] = useState<Vehicle>();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<BannerNotice>();
  const { pending, persist, clear: clearPending, isCurrent } = usePendingRequest<Pending>(storage, entry => entry.key);
  const [history, setHistory] = useState<{ id: string; items: History[]; next: string | null }>();
  const load = useCallback(async () => {
    const value = await api.request<{ items: Vehicle[] }>('/admin/fleet');
    setRows(value.items);
  }, [api]);
  useEffect(() => { void load().catch(err => setMessage({ tone: 'error', text: err.message })); }, [load]);
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage(undefined);
    try { await work(); }
    catch (err) { setMessage({ tone: 'error', text: err instanceof Error ? err.message : '操作未完成' }); }
    finally { setBusy(false); }
  }
  async function submit(entry: Pending) {
    try {
      await api.request('/admin/fleet', 'POST', entry.body, entry.key);
      if (!clearPending(entry)) return;
      setForm(undefined);
      await load();
      setMessage({ tone: 'info', text: entry.body.remove ? '车辆已删除，历史班次和维护记录已保留。' : '车辆已保存，排班约束同步生效。' });
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408) clearPending(entry);
      throw err;
    }
  }
  function manage(row: Vehicle, remove: boolean) {
    const reason = remove ? '删除车辆' : row.enabled ? '停用车辆' : '启用车辆';
    const note = remove ? '车辆将从车队列表移除，历史班次与维护记录保留。' : '车辆档案将保留。';
    if (!confirm(reason + '「' + row.plate + '」？' + note)) return;
    const entry: Pending = { key: crypto.randomUUID(), body: {
      id: row.id, reason, item: { ...row, enabled: remove ? false : !row.enabled },
      ...(remove ? { remove: true } : {}),
    } };
    void run(async () => {
      persist(entry);
      await submit(entry);
    });
  }
  function change(value: Partial<Vehicle>) { setForm(old => ({ ...old, ...value })); }
  async function showHistory(id: string, before = '') {
    const value = await api.request<{ items: History[]; next: string | null }>('/admin/fleet/' + id + '/history?' + new URLSearchParams({ ...(before ? { before } : {}) }));
    setHistory(old => ({ id, items: before && old?.id === id ? [...old.items, ...value.items] : value.items, next: value.next }));
  }
  const visible = rows.filter(row => (row.name + row.plate).toUpperCase().includes(filter.trim().toUpperCase()));
  const recoveryActions = pending && <div className="mt-3 flex flex-wrap gap-3">
        <button type="button" className={secondaryButton} disabled={busy} onClick={() => void run(async () => {
          try {
            await api.request('/admin/fleet/results/' + pending.key);
          } catch (err) {
            if (!isCurrent(pending)) return;
            if (!(err instanceof ApiError) || err.status !== 404) throw err;
            return submit(pending);
          }
          if (!clearPending(pending)) return;
          setForm(undefined);
          await load();
          setMessage({ tone: 'info', text: '已核对原操作结果。' });
        })}>核对并恢复原保存</button>
        <button type="button" className={secondaryButton} disabled={busy} onClick={() => {
          clearPending();
          void run(load);
        }}>放弃并解锁</button>
      </div>;
  return <>
    <BusinessHeading title="车辆管理" description="维护车辆资料与保养时段，排班同步核对车辆状态和容量。">
      <button className={primaryButton} disabled={busy || !!pending} onClick={() => { setForm(fresh()); setReason('新增车辆档案'); }}>新增车辆</button>
    </BusinessHeading>
    <div className={panel + ' mb-6 flex flex-wrap gap-3'}>
      <input aria-label="搜索车辆" className={field + ' flex-1'} placeholder="搜索车牌或车辆名称" value={filter} onChange={event => setFilter(event.target.value)} />
      <button className={secondaryButton} disabled={busy} onClick={() => void run(load)}>刷新</button>
      <Link className={secondaryButton} to="/admin/schedules">班次安排</Link>
    </div>
    {message && <StatusBanner tone={message.tone} className="mb-5">{message.text}</StatusBanner>}
    {pending && <div className={panel + ' mb-5'}>
      <p>上次车辆操作结果待核对。放弃核对将解锁操作并刷新车辆列表。</p>
      {recoveryActions}
    </div>}
    <BusinessTable headings={['车辆 / 车牌', '座位', '里程', '状态', '保养时段', '操作']} empty={!rows.length ? '暂无车辆档案，可按现有班次车牌登记。' : !visible.length ? '没有匹配的车辆，请调整搜索条件。' : undefined}>
      {visible.map(row => <tr key={row.id}>
        <td><strong className="whitespace-nowrap font-mono font-semibold">{row.plate}</strong><small className="mt-1 block">{row.name}</small></td>
        <td className="whitespace-nowrap tabular-nums">{row.seats} 座</td><td className="whitespace-nowrap tabular-nums">{row.mileage.toLocaleString()} km</td>
        <td><StatusBadge tone={row.enabled ? 'ok' : 'neutral'} dot>{row.enabled ? '启用' : '停用'}</StatusBadge></td><td className="whitespace-nowrap tabular-nums">{row.blocks.length} 段</td>
        <td className="whitespace-nowrap"><div className="flex gap-1">
          <button className={actionLinkButton} disabled={busy || !!pending} onClick={() => { setForm(structuredClone(row)); setReason('更新车辆资料'); }}>维护</button>
          <button className={actionLinkButton} disabled={busy} onClick={() => void run(() => showHistory(row.id))}>历史记录</button>
          <button className={actionLinkButton} disabled={busy || !!pending}
            onClick={() => manage(row, false)}>{row.enabled ? '停用' : '启用'}</button>
          <button className={actionLinkButton + ' text-error'} disabled={busy || !!pending}
            onClick={() => manage(row, true)}>删除</button>
        </div></td>
      </tr>)}
    </BusinessTable>
    {form && <BusinessModal title={form.id ? '维护车辆' : '新增车辆'} close={() => { if (!busy && !pending) setForm(undefined); }}>
      <form className="space-y-5" onSubmit={event => {
        event.preventDefault();
        if (busy || pending) return;
        const entry = { key: crypto.randomUUID(), body: { ...(form.id ? { id: form.id } : {}), item: form, reason: reason.trim() } };
        persist(entry);
        void run(() => submit(entry));
      }}>
        <fieldset disabled={busy || !!pending} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block space-y-2 text-sm">车牌号<input required className={field} value={form.plate} onChange={event => change({ plate: event.target.value.toUpperCase() })} /></label>
            <label className="block space-y-2 text-sm">车辆名称<input required maxLength={80} className={field} value={form.name} onChange={event => change({ name: event.target.value })} /></label>
            <label className="block space-y-2 text-sm">乘客座位<input type="number" min={1} max={200} required className={field} value={form.seats} onChange={event => change({ seats: Number(event.target.value) })} /></label>
            <label className="block space-y-2 text-sm">累计里程（km）<input type="number" min={0} max={10000000} required className={field} value={form.mileage} onChange={event => change({ mileage: Number(event.target.value) })} /></label>
          </div>
          <label className="flex gap-2 text-sm"><input type="checkbox" checked={form.enabled} onChange={event => change({ enabled: event.target.checked })} />启用车辆</label>
          <label className="block space-y-2 text-sm">保养与车辆备注<textarea maxLength={500} className={field} value={form.notes} onChange={event => change({ notes: event.target.value })} /></label>
          <div className="flex items-center justify-between"><h3 className="font-semibold">保养 / 不可用时段（北京时间）</h3><button type="button" className={secondaryButton} onClick={() => change({ blocks: [...form.blocks, { startAt: '', endAt: '', reason: '' }] })}>添加时段</button></div>
          {form.blocks.map((block, index) => <div className={panel + ' space-y-3'} key={index}>
            <div className="grid gap-3 sm:grid-cols-2">{(['startAt', 'endAt'] as const).map(key => <label className="block space-y-2 text-sm" key={key}>{key === 'startAt' ? '开始' : '结束'}<input required type="datetime-local" className={field} value={localTime(block[key])} onChange={event => change({ blocks: form.blocks.map((item, n) => n === index ? { ...item, [key]: event.target.value ? event.target.value + ':00+08:00' : '' } : item) })} /></label>)}</div>
            <label className="block space-y-2 text-sm">事由<input required maxLength={200} className={field} value={block.reason} onChange={event => change({ blocks: form.blocks.map((item, n) => n === index ? { ...item, reason: event.target.value } : item) })} /></label>
            <button type="button" className="min-h-11 text-error" onClick={() => change({ blocks: form.blocks.filter((_, n) => n !== index) })}>移除此时段</button>
          </div>)}
          <label className="block space-y-2 text-sm">本次变更原因<input required maxLength={200} className={field} value={reason} onChange={event => setReason(event.target.value)} /></label>
          <button className={primaryButton}>保存车辆</button>
        </fieldset>
        {message && <StatusBanner tone={message.tone}>{message.text}</StatusBanner>}
        {recoveryActions}
      </form>
    </BusinessModal>}
    {history && <BusinessModal title="车辆维护历史" close={() => setHistory(undefined)}>
      <BusinessTable headings={['时间', '版本', '里程', '状态', '备注 / 不可用时段']} empty={!history.items.length ? '暂无维护记录' : undefined}>
        {history.items.map(item => <tr key={item.sequence}><td className="whitespace-nowrap tabular-nums">{chinaTime(item.at)}</td><td className="whitespace-nowrap tabular-nums">{item.vehicle.version}</td><td className="whitespace-nowrap tabular-nums">{item.vehicle.mileage} km</td><td><StatusBadge tone={item.vehicle.enabled ? 'ok' : 'neutral'} dot>{item.vehicle.enabled ? '启用' : '停用'}</StatusBadge></td><td>{item.vehicle.notes || '—'}{item.vehicle.blocks.map((block, index) => <small key={index} className="mt-2 block">{chinaTime(block.startAt)} 至 {chinaTime(block.endAt)} · {block.reason}</small>)}</td></tr>)}
      </BusinessTable>
      {history.next && <button className={secondaryButton} disabled={busy} onClick={() => void run(() => showHistory(history.id, history.next))}>更早记录</button>}
    </BusinessModal>}
  </>;
}
