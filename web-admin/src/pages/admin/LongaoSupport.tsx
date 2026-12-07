import { usePendingRequest } from './use-pending-request';
import { useCallback, useEffect, useState } from 'react';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ApiError } from '@/lib/longao/staff-api';
import { type BannerNotice, StatusBanner, StatusBadge, actionLinkButton, BusinessHeading, BusinessModal, BusinessTable, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';
import { chinaTime } from '@/lib/longao/types';

interface Ticket {
  id: string; subject: string; orderId: string; state: string; version: number; updatedAt: string;
  replies: { kind: string; body: string; at: string }[];
}
interface Pending { id: string; body: { body: string; version: number; close: boolean; requestKey: string } }
const labels: Record<string, string> = { OPEN: '待回复', ANSWERED: '已回复', CLOSED: '已结案' };
export default function LongaoSupport() {
  const { api, me } = useLongaoAuth();
  const [items, setItems] = useState<Ticket[]>([]);
  const [next, setNext] = useState('');
  const [detail, setDetail] = useState<Ticket>();
  const [reply, setReply] = useState('');
  const [close, setClose] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<BannerNotice>();
  const storage = 'longao.web.support.' + me.principal.staffId;
  const { pending, persist, clear } = usePendingRequest<Pending>(storage, entry => entry.body.requestKey);
  const load = useCallback(async (cursor = '') => {
    const data = await api.request<{ items: Ticket[]; next: string }>('/admin/support?after=' + cursor);
    setItems(old => cursor ? [...old, ...data.items] : data.items);
    setNext(data.next || '');
  }, [api]);
  useEffect(() => { void load().catch(err => setMessage({ tone: 'error', text: err.message })); }, [load]);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setMessage(undefined);
    try { await work(); } catch (err) { setMessage({ tone: 'error', text: err instanceof Error ? err.message : '操作未完成' }); }
    finally { setBusy(false); }
  }
  async function save(entry: Pending) {
    try {
      const saved = await api.request<Ticket>('/admin/support/' + entry.id + '/reply', 'POST', entry.body);
      if (!clear(entry)) return;
      setDetail(saved);
      setReply('');
      setClose(false);
      await load();
      setMessage({ tone: 'info', text: '工单已更新，乘客可在小程序查看。' });
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) clear(entry);
      throw err;
    }
  }
  return <>
    <BusinessHeading title="客服工单" description="处理乘客在小程序提交的反馈，回复与处理状态同步保存。">
      <button className={secondaryButton} disabled={busy} onClick={() => void run(() => load())}>刷新工单</button>
    </BusinessHeading>
    {message && <StatusBanner tone={message.tone} className="mb-5">{message.text}</StatusBanner>}
    {pending && <section className={panel + ' mb-5 space-y-3'}>
      <p>原回复结果待核对。放弃核对将解锁操作并刷新工单列表。</p>
      <div className="mt-3 flex flex-wrap gap-3">
        <button className={secondaryButton} disabled={busy} onClick={() => void run(() => save(pending))}>核对原回复</button>
        <button className={secondaryButton} disabled={busy} onClick={() => {
          clear();
          void run(() => load());
        }}>放弃并解锁</button>
      </div>
    </section>}
    <BusinessTable headings={['主题', '状态', '更新时间', '操作']} empty={!items.length ? '暂无工单' : undefined}>
      {items.map(item => <tr key={item.id}><td>{item.subject}</td><td><StatusBadge state={item.state} dot>{labels[item.state] || item.state}</StatusBadge></td><td className="whitespace-nowrap tabular-nums">{chinaTime(item.updatedAt)}</td><td className="whitespace-nowrap"><button className={actionLinkButton} disabled={busy} onClick={() => void run(async () => {
        setDetail(await api.request('/admin/support/' + item.id));
        setReply('');
        setClose(false);
      })}>查看与回复</button></td></tr>)}
    </BusinessTable>
    {next && <button className={secondaryButton + ' mt-4'} disabled={busy} onClick={() => void run(() => load(next))}>加载更多</button>}
    {detail && <BusinessModal title={detail.subject} close={() => { if (!busy) setDetail(undefined); }}>
      <p>{labels[detail.state]} {detail.orderId ? '· 关联订单 ' + detail.orderId : ''}</p>
      {detail.replies.map((entry, i) => <section className={panel + ' space-y-2'} key={i}><p className="text-sm text-on-surface-variant">{entry.kind === 'STAFF' ? '客服' : '乘客'} · {chinaTime(entry.at)}</p><p className="whitespace-pre-wrap break-words">{entry.body}</p></section>)}
      {message && <StatusBanner tone={message.tone}>{message.text}</StatusBanner>}
      {detail.state !== 'CLOSED' && <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        void run(async () => {
          const entry = { id: detail.id, body: { body: reply.trim(), close, version: detail.version, requestKey: crypto.randomUUID() } };
          persist(entry);
          await save(entry);
        });
      }}><fieldset disabled={busy || !!pending} className="space-y-4">
        <label className="block space-y-2">回复内容<textarea required maxLength={2000} className={field} value={reply} onChange={event => setReply(event.target.value)} /></label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={close} onChange={event => setClose(event.target.checked)} />回复并结案</label>
        <button className={primaryButton}>{close ? '确认回复并结案' : '提交回复'}</button>
      </fieldset></form>}
    </BusinessModal>}
  </>;
}
