import { usePendingRequest } from './use-pending-request';
import { useEffect, useState } from 'react';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ApiError } from '@/lib/longao/staff-api';
import { money, chinaTime, type Trip } from '@/lib/longao/types';
import { BusinessTable, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';

interface Impact {
  notice: string;
  occupancyFloor: number | null;
  checks: { key: string; label: string; count: number | null; detail: string }[];
  segments: { fromName: string; toName: string; capacity: number; occupied: number; remaining: number }[] | null;
}
interface Suspension {
  previewToken: string;
  orderCount: number;
  tickets: number;
  expectedFen: number;
  paymentPending: number;
  refundPending: number;
  paidWithoutTicket: number;
  decision: { confirmedAt: string; reason: string } | null;
}
export default function TripImpact({ trip, updated }: { trip: Trip; updated: () => Promise<void> }) {
  const { api, me } = useLongaoAuth();
  const [impact, setImpact] = useState<Impact>();
  const [suspension, setSuspension] = useState<Suspension>();
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const storage = `longao.web.suspension.${me.principal.staffId}.${trip.id}`;
  const { pending, persist, clear, isCurrent } = usePendingRequest<{ key: string; previewToken: string; reason: string }>(
    storage, entry => entry.key,
  );
  useEffect(() => {
    void api.request<Impact>(`/admin/catalog/trips/${trip.id}/impact?version=${trip.version}`)
      .then(setImpact).catch(err => setMessage(err.message));
  }, [api, trip.id, trip.version]);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try { await work(); } catch (err) { setMessage(err instanceof Error ? err.message : '操作未完成'); }
    finally { setBusy(false); }
  }
  async function submit(entry: NonNullable<typeof pending>) {
    try {
      await api.request('/admin/trip-suspensions/' + trip.id, 'POST', { previewToken: entry.previewToken, reason: entry.reason }, entry.key);
      if (!clear(entry)) return;
      setConfirmed(false);
      setSuspension(await api.request<Suspension>('/admin/trip-suspensions/' + trip.id));
      await updated();
      setMessage('整班停运已登记，请在退款管理核对后续退款。');
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408) {
        clear(entry);
        setConfirmed(false);
        setSuspension(undefined);
      }
      throw err;
    }
  }
  return <div className="space-y-5">
    <p>{chinaTime(trip.departureAt)} · 当前版本 {trip.version}</p>
    {message && <p role="alert" className="text-error">{message}</p>}
    {impact && <>
      <p className="text-sm text-on-surface-variant">{impact.notice}</p>
      <BusinessTable headings={['关联记录', '数量', '说明']}>
        {impact.checks.map(check => <tr key={check.key}><td>{check.label}</td><td>{check.count ?? '未核实'}</td><td>{check.detail}</td></tr>)}
      </BusinessTable>
      {impact.segments && <BusinessTable headings={['区间', '容量', '占用', '剩余']}>
        {impact.segments.map((segment, i) => <tr key={i}><td>{segment.fromName} → {segment.toName}</td><td>{segment.capacity}</td><td>{segment.occupied}</td><td>{segment.remaining}</td></tr>)}
      </BusinessTable>}
    </>}
    {pending ? <section className={panel}>
      <p>原停运结果待核对。放弃核对将解锁操作并刷新停运状态和班次列表。</p>
      <div className="mt-3 flex flex-wrap gap-3">
        <button className={secondaryButton} disabled={busy} onClick={() => void run(async () => {
          const latest = await api.request<Suspension>('/admin/trip-suspensions/' + trip.id);
          if (!isCurrent(pending)) return;
          if (latest.decision) {
            clear();
            setSuspension(latest);
            await updated();
          } else await submit(pending);
        })}>核对原停运结果</button>
        <button className={secondaryButton} disabled={busy} onClick={() => {
          clear();
          setConfirmed(false);
          setSuspension(undefined);
          void run(async () => {
            try {
              setSuspension(await api.request<Suspension>('/admin/trip-suspensions/' + trip.id));
            } finally {
              await updated();
            }
          });
        }}>放弃并解锁</button>
      </div>
    </section> : <button className={secondaryButton} disabled={busy} onClick={() => void run(async () => {
      setConfirmed(false);
      setSuspension(await api.request<Suspension>('/admin/trip-suspensions/' + trip.id));
    })}>预览整班停运</button>}
    {suspension && <section className={panel + ' space-y-4'}>
      {suspension.decision ? <p>已停运：{suspension.decision.reason} · {chinaTime(suspension.decision.confirmedAt)}</p> : <>
        <h3 className="text-lg font-semibold">确认整班停运</h3>
        <p>关联 {suspension.orderCount} 个订单、{suspension.tickets} 张票；票面金额合计 {money(suspension.expectedFen)}。</p>
        <p>待付款 {suspension.paymentPending} 单 · 未结束退款 {suspension.refundPending} 笔 · 已付未出票 {suspension.paidWithoutTicket} 单。</p>
        <p className="text-sm text-on-surface-variant">停运将停止新售并登记受影响订单的处理依据。以上票面金额并非实际退款结果，后续须在退款管理逐项核对。</p>
        <label className="block space-y-2 text-sm">停运原因<input className={field} maxLength={200} value={reason} disabled={busy || !!pending} onChange={event => { setReason(event.target.value); setConfirmed(false); }} /></label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={busy || !!pending} onChange={event => setConfirmed(event.target.checked)} />已核对班次及乘客影响，确认办理正式停运。</label>
        <button className={primaryButton} disabled={busy || !!pending || !confirmed || !reason.trim()} onClick={() => void run(async () => {
          const entry = { key: crypto.randomUUID(), previewToken: suspension.previewToken, reason: reason.trim() };
          persist(entry);
          await submit(entry);
        })}>确认整班停运</button>
      </>}
    </section>}
  </div>;
}
