import { usePendingRequest } from './use-pending-request';
import { useCallback, useEffect, useState } from 'react';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ApiError } from '@/lib/longao/staff-api';
import { type BannerNotice, StatusBanner, StatusBadge, actionLinkButton, BusinessHeading, BusinessModal, BusinessTable, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';
import { chinaTime } from '@/lib/longao/types';

interface Content { id?: string; title: string; body: string; published: boolean; version: number; updatedAt?: string }
export default function LongaoContent() {
  const { api, me } = useLongaoAuth();
  const [items, setItems] = useState<Content[]>([]);
  const [form, setForm] = useState<Content>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<BannerNotice>();
  const storage = 'longao.web.content.' + me.principal.staffId;
  const { pending, persist, clear } = usePendingRequest<Content & { requestKey: string }>(
    storage, entry => entry.requestKey,
  );
  const load = useCallback(async () => { setItems((await api.request<{ content: Content[] }>('/admin/content')).content); }, [api]);
  useEffect(() => { void load().catch(err => setMessage({ tone: 'error', text: err.message })); }, [load]);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setMessage(undefined);
    try { await work(); } catch (err) { setMessage({ tone: 'error', text: err instanceof Error ? err.message : '操作未完成' }); }
    finally { setBusy(false); }
  }
  async function save(body: NonNullable<typeof pending>) {
    try {
      await api.request('/admin/content', 'POST', body);
      if (!clear(body)) return;
      setForm(undefined);
      await load();
      setMessage({ tone: 'info', text: body.published ? '已发布，小程序说明页可读取此内容。' : '已保存为未发布内容。' });
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) clear(body);
      throw err;
    }
  }
  return <>
    <BusinessHeading title="运营内容" description="维护小程序公开说明；草稿仅管理员可见。">
      <button className={primaryButton} disabled={busy || !!pending} onClick={() => setForm({ title: '', body: '', published: false, version: 0 })}>新增内容</button>
    </BusinessHeading>
    {message && <StatusBanner tone={message.tone} className="mb-5">{message.text}</StatusBanner>}
    {pending && <section className={panel + ' mb-5 space-y-3'}>
      <p>原保存结果待核对。放弃核对将解锁操作并刷新内容列表。</p>
      <div className="mt-3 flex flex-wrap gap-3">
        <button className={secondaryButton} disabled={busy} onClick={() => void run(() => save(pending))}>核对原保存</button>
        <button className={secondaryButton} disabled={busy} onClick={() => {
          clear();
          void run(load);
        }}>放弃并解锁</button>
      </div>
    </section>}
    <BusinessTable headings={['标题', '状态', '更新时间', '操作']} empty={!items.length ? '暂无运营内容' : undefined}>
      {items.map(item => <tr key={item.id}><td>{item.title}</td><td><StatusBadge tone={item.published ? 'ok' : 'neutral'} dot>{item.published ? '已发布' : '未发布'}</StatusBadge></td><td className="whitespace-nowrap tabular-nums">{chinaTime(item.updatedAt)}</td><td className="whitespace-nowrap"><button className={actionLinkButton} disabled={busy || !!pending} onClick={() => setForm({ ...item })}>编辑</button></td></tr>)}
    </BusinessTable>
    {form && <BusinessModal title="编辑运营内容" close={() => { if (!busy) setForm(undefined); }}>
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        void run(async () => {
          const { updatedAt: _updatedAt, ...fields } = form;
          const body = { ...fields, requestKey: crypto.randomUUID() };
          persist(body);
          await save(body);
        });
      }}>
        <fieldset disabled={busy || !!pending} className="space-y-4">
          <label className="block space-y-2">标题<input required maxLength={100} className={field} value={form.title} onChange={event => setForm({ ...form, title: event.target.value })} /></label>
          <label className="block space-y-2">正文<textarea required maxLength={5000} rows={10} className={field} value={form.body} onChange={event => setForm({ ...form, body: event.target.value })} /></label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={form.published} onChange={event => setForm({ ...form, published: event.target.checked })} />发布到小程序公开说明</label>
          <button className={primaryButton}>{form.published ? '确认保存并发布' : '保存草稿 / 下架'}</button>
        </fieldset>
        {message && <StatusBanner tone={message.tone}>{message.text}</StatusBanner>}
      </form>
    </BusinessModal>}
  </>;
}
