import { usePendingRequest } from './use-pending-request';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ApiError } from '@/lib/longao/staff-api';
import { chinaTime, money, status, type OrderDetail } from '@/lib/longao/types';
import { type BannerNotice, StatusBanner, StatusBadge, actionLinkButton, BusinessHeading, BusinessModal, BusinessTable, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';

interface Care {
  id: string;
  orderId: string;
  state: string;
  version: number;
  amountFen: number;
  reason: string;
  modeLabel: string;
  createdAt: string;
}
interface Board {
  records: Care[];
  candidates: { orderId: string; incidentId: string; orderNo: string; routeName: string; remainingFen: number }[];
  canPropose: boolean;
  canExecute: boolean;
  notice: string;
}
interface Pending { path: string; body: Record<string, unknown> & { requestKey: string } }
export default function JourneyCare() {
  const { api, me } = useLongaoAuth();
  const [params] = useSearchParams();
  const [orderNo, setOrderNo] = useState(params.get('order') || '');
  const [order, setOrder] = useState<OrderDetail>();
  const [board, setBoard] = useState<Board>();
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [candidate, setCandidate] = useState('');
  const [mode, setMode] = useState('CONTINUE');
  const [amount, setAmount] = useState('');
  const [detail, setDetail] = useState<{ record: Care; events: { action: string; created_at: string }[] }>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<BannerNotice>();
  const storage = 'longao.web.care.' + me.principal.staffId;
  const { pending, persist, clear } = usePendingRequest<Pending>(storage, entry => entry.body.requestKey);
  const load = useCallback(async () => { setBoard(await api.request<Board>('/admin/bus-care')); }, [api]);
  useEffect(() => { void load().catch(err => setMessage({ tone: 'error', text: err.message })); }, [load]);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setMessage(undefined);
    try { await work(); } catch (err) { setMessage({ tone: 'error', text: err instanceof Error ? err.message : '操作未完成' }); }
    finally { setBusy(false); }
  }
  async function submit(entry: Pending) {
    try {
      await api.request(entry.path, 'POST', entry.body);
      if (!clear(entry)) return;
      await load();
      setMessage({ tone: 'info', text: entry.path.endsWith('/incidents') ? '运行异常已登记，可选择订单拟定方案。' : '方案已提交，等待乘客在小程序确认。' });
      setReason('');
      setEvidence('');
      setOrder(undefined);
      setCandidate('');
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) clear(entry);
      throw err;
    }
  }
  async function save(path: string, body: Record<string, unknown>) {
    const entry = { path, body: { ...body, requestKey: crypto.randomUUID() } };
    persist(entry);
    await submit(entry);
  }
  const selected = board?.candidates.find(item => item.orderId + ':' + item.incidentId === candidate);
  return <>
    <BusinessHeading title="途中异常售后" description="登记已发车订单的运行异常，拟定处理方案，由乘客在小程序确认后办理。">
      <button className={secondaryButton} disabled={busy} onClick={() => void run(load)}>刷新售后</button>
    </BusinessHeading>
    {message && <StatusBanner tone={message.tone} className="mb-5">{message.text}</StatusBanner>}
    {board?.notice && <p className="mb-5 text-sm text-on-surface-variant">{board.notice}</p>}
    {pending && <section className={panel + ' mb-6 space-y-3'}>
      <p>上次登记结果待核对。放弃核对将解锁操作并刷新售后列表。</p>
      <div className="mt-3 flex flex-wrap gap-3">
        <button className={secondaryButton} disabled={busy} onClick={() => void run(() => submit(pending))}>核对原登记结果</button>
        <button className={secondaryButton} disabled={busy} onClick={() => {
          clear();
          void run(load);
        }}>放弃并解锁</button>
      </div>
    </section>}
    {board?.canPropose && <section className={panel + ' mb-6 space-y-5'}>
      <h2 className="text-xl font-semibold">登记与拟定方案</h2>
      <fieldset disabled={busy || !!pending} className="space-y-4">
        <div className="flex flex-wrap gap-3"><input aria-label="异常订单号" className={field + ' flex-1'} placeholder="输入订单号，先核对订单" value={orderNo} onChange={event => { setOrderNo(event.target.value); setOrder(undefined); }} />
          <button className={secondaryButton} disabled={!orderNo.trim()} onClick={() => void run(async () => {
            setOrder(undefined);
            setOrder(await api.request<OrderDetail>('/admin/orders/' + encodeURIComponent(orderNo.trim())));
          })}>核对订单</button>
        </div>
        {order && <p>{order.orderNo} · {order.routeName} · {chinaTime(order.departureAt)} · {status(order.status)}</p>}
        <label className="block space-y-2 text-sm">异常 / 方案原因<textarea className={field} maxLength={300} value={reason} onChange={event => setReason(event.target.value)} /></label>
        <label className="block space-y-2 text-sm">核实依据<textarea className={field} maxLength={600} value={evidence} onChange={event => setEvidence(event.target.value)} placeholder="填写已核实的情况和凭证说明" /></label>
        <button className={secondaryButton} disabled={!order || !reason.trim() || !evidence.trim()} onClick={() => void run(() => save('/admin/bus-care/incidents', {
          tripId: order.tripId, orderIds: [order.id], reason: reason.trim(), evidence: evidence.trim(),
        }))}>为已核对订单登记运行异常</button>
        <hr className="border-outline-variant" />
        <label className="block space-y-2 text-sm">可拟定方案的订单<select className={field} value={candidate} onChange={event => { setCandidate(event.target.value); setAmount(''); }}>
          <option value="">选择已登记异常的订单</option>{board.candidates.map(item => <option key={item.orderId + item.incidentId} value={item.orderId + ':' + item.incidentId}>{item.orderNo} · {item.routeName} · 余款 {money(item.remainingFen)}</option>)}
        </select></label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-2 text-sm">服务方案<select className={field} value={mode} onChange={event => setMode(event.target.value)}><option value="CONTINUE">继续服务，退还部分票款</option><option value="TERMINATE">终止剩余服务，退还全部余款</option></select></label>
          {mode === 'CONTINUE' ? <label className="block space-y-2 text-sm">拟退金额（元）<input className={field} inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></label> : <p className="self-end py-3">拟退金额：{selected ? money(selected.remainingFen) : '请先选择订单'}</p>}
        </div>
        <button className={primaryButton} disabled={!selected || !reason.trim() || !evidence.trim()} onClick={() => void run(async () => {
          if (mode === 'CONTINUE' && !/^\d+(\.\d{1,2})?$/.test(amount)) throw new Error('金额最多填写两位小数');
          const amountFen = mode === 'TERMINATE' ? selected.remainingFen : Math.round(Number(amount) * 100);
          if (!Number.isSafeInteger(amountFen)) throw new Error('金额无效');
          await save('/admin/bus-care', { orderId: selected.orderId, incidentId: selected.incidentId, mode, amountFen, reason: reason.trim(), evidence: evidence.trim() });
        })}>提交方案，等待乘客确认</button>
      </fieldset>
    </section>}
    <BusinessTable headings={['订单编号', '方案', '金额', '状态', '操作']} empty={!board?.records.length ? '暂无途中售后方案' : undefined}>
      {board?.records.map(record => <tr key={record.id}><td className="break-all">{record.orderId}</td><td>{record.modeLabel}</td><td className="whitespace-nowrap tabular-nums">{money(record.amountFen)}</td><td><StatusBadge state={record.state} dot>{status(record.state)}</StatusBadge></td><td className="whitespace-nowrap"><button className={actionLinkButton} disabled={busy} onClick={() => void run(async () => {
        setConfirm(false);
        setDetail(await api.request('/admin/bus-care/' + record.id));
      })}>查看与处理</button></td></tr>)}
    </BusinessTable>
    {detail && <BusinessModal title="途中售后方案" close={() => { if (!busy) { setDetail(undefined); setConfirm(false); } }}>
      <p>{detail.record.modeLabel} · {money(detail.record.amountFen)} · {status(detail.record.state)}</p>
      <p>{detail.record.reason}</p>
      <p className="text-sm text-on-surface-variant">{board?.notice}</p>
      {detail.events.map((event, i) => <p key={i} className="text-sm">{chinaTime(event.created_at)} · {status(event.action)}</p>)}
      {message && <StatusBanner tone={message.tone}>{message.text}</StatusBanner>}
      {board?.canExecute && detail.record.state === 'ACCEPTED' && <>
        <label className="flex items-start gap-2"><input type="checkbox" checked={confirm} disabled={busy} onChange={event => setConfirm(event.target.checked)} />已核对乘客同意记录、原订单和拟退金额，确认执行退款。</label>
        <button className={primaryButton} disabled={busy || !confirm} onClick={() => void run(async () => {
          const expected = detail.record;
          setConfirm(false);
          const fresh = await api.request<typeof detail>('/admin/bus-care/' + expected.id);
          setDetail(fresh);
          if (fresh.record.version !== expected.version || fresh.record.amountFen !== expected.amountFen || fresh.record.state !== 'ACCEPTED') throw new Error('方案状态已变化，请重新核对。');
          try {
            await api.request('/admin/bus-care/' + expected.id + '/execute', 'POST', { version: expected.version, amountFen: expected.amountFen });
          } finally {
            setDetail(await api.request('/admin/bus-care/' + expected.id));
            await load();
          }
        })}>执行已同意方案的退款</button>
      </>}
      {detail.record.state === 'PROCESSING' && <button className={secondaryButton} disabled={busy} onClick={() => void run(async () => {
        await api.request('/admin/bus-care/' + detail.record.id + '/recover', 'POST', {});
        setDetail(await api.request('/admin/bus-care/' + detail.record.id));
        await load();
      })}>查询原退款结果</button>}
    </BusinessModal>}
  </>;
}
