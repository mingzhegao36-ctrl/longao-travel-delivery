import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ApiError } from '@/lib/longao/staff-api';
import { BusinessTable, StatusBanner, actionLinkButton, field, secondaryButton } from '@/components/BusinessUI';
import { usePendingRequest } from './use-pending-request';

type Driver = { accountId: string; driverId: string; version: number; label: string; paused: boolean };
const verbs = { delete: '删除', pause: '停用', resume: '启用' };
type Action = keyof typeof verbs;
type Entry = { key: string; body: Pick<Driver, 'accountId' | 'driverId' | 'version'> & { action: Action } };

export default function DriverRoster() {
  const { api, me } = useLongaoAuth();
  const [rows, setRows] = useState<Driver[]>([]);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { pending, persist, clear } = usePendingRequest<Entry>('driver.manage.' + me.principal.staffId, e => e.key);
  const load = useCallback(async () => {
    setError('');
    try {
      const data = await api.request<{ items: Driver[] }>('/admin/drivers/roster');
      setRows(data.items);
    } catch (e) {
      setError(e instanceof Error ? e.message : '未能获取司机列表');
    }
  }, [api]);
  useEffect(() => { void load(); }, [load]);

  async function submit(entry: Entry) {
    if (busy) return;
    setBusy(true);
    try {
      persist(entry);
      await api.request('/admin/driver-invitations/manage', 'POST', entry.body, entry.key);
      if (clear(entry)) await load();
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408) clear(entry);
      setError(e instanceof Error ? e.message : '操作未完成');
    } finally {
      setBusy(false);
    }
  }
  function change(row: Driver, action: Action) {
    const note = action === 'delete' ? '解除司机绑定，再加入需重新邀请。保留乘客账号和历史记录。'
      : action === 'pause' ? '暂时停止调度和核销，之后可以重新启用。' : '恢复司机资格。';
    if (!confirm(verbs[action] + '司机「' + row.label + '」？' + note)) return;
    const { accountId, driverId, version } = row;
    void submit({ key: crypto.randomUUID(), body: { accountId, driverId, version, action } });
  }
  const visible = rows.filter(d => d.label.includes(search.trim()));
  return <section className="mb-6">
    <div className="mb-3 flex flex-wrap gap-3">
      <input aria-label="搜索司机" className={field + ' max-w-xs'} placeholder="搜索司机或车队"
        value={search} onChange={e => setSearch(e.target.value)} />
      <button className={secondaryButton} disabled={busy} onClick={() => void load()}>刷新</button>
      <Link className={secondaryButton} to="/admin/schedules">查看排班</Link>
    </div>
    {error && <StatusBanner tone="error">{error}</StatusBanner>}
    {pending && <div className="my-3 flex items-center gap-3">
      {verbs[pending.body.action]}司机的结果待核对
      <button className={secondaryButton} disabled={busy} onClick={() => void submit(pending)}>重试原操作</button>
      <button className={secondaryButton} disabled={busy} onClick={() => {
        clear(pending);
        void load();
      }}>放弃并解锁</button>
    </div>}
    <BusinessTable headings={['司机 / 所属车队', '状态', '操作']}
      empty={!visible.length ? search ? '没有匹配的司机' : '暂无已绑定司机' : undefined}>
      {visible.map(row => <tr key={row.accountId}>
        <td>{row.label}</td><td>{row.paused ? '已停用' : '已启用'}</td>
        <td><button className={actionLinkButton} disabled={busy || !!pending}
          onClick={() => change(row, row.paused ? 'resume' : 'pause')}>{row.paused ? '启用' : '停用'}</button>
          <button className={actionLinkButton + ' text-error'} disabled={busy || !!pending}
            onClick={() => change(row, 'delete')}>删除</button></td>
      </tr>)}
    </BusinessTable>
  </section>;
}
