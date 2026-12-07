import { useCallback, useEffect, useRef, useState } from 'react';
import { BusinessHeading, BusinessTable, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { chinaTime, money, type AdminUser, type AdminUserBase, type AdminUserDetail, type Page } from '@/lib/longao/types';
import UserDetailModal from './UserDetailModal';

const initial = { q: '', status: '', phoneBound: '', role: '' };
const filterLabel = 'block space-y-2 text-xs font-medium text-on-surface-variant';
const muted = 'text-xs text-on-surface-variant';
const badge = 'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium';
const footer = 'mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-outline-variant/40 '
  + 'bg-surface-container/40 px-4 py-3 text-sm text-on-surface-variant';

function identityBadge(user: AdminUserBase) {
  const driver = user.isDriver ?? user.roles.includes('DRIVER');
  const color = driver ? ' bg-violet-500/10 text-violet-700 dark:text-violet-300' : ' bg-surface-container-high text-on-surface-variant';
  return <span className={badge + color}>{driver ? '司机' : '乘客'}</span>;
}

function avatar(user: AdminUserBase, size: string) {
  return <span aria-hidden="true" className={size + ' grid shrink-0 place-items-center rounded-full bg-primary/10 font-semibold text-primary'}>
    {Array.from(user.nickname || user.realName || user.realNameMasked || '客')[0]}
  </span>;
}

function renderUserSummary(detail: AdminUserDetail, copy: (value: string) => void) {
  const { user, stats } = detail;
  return <div className={panel + ' !p-4'}>
    <div className="flex items-start gap-3">
      {avatar(user, 'size-11')}
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="break-all text-lg font-bold">{user.nickname || '未设置昵称'}</h3>
          {identityBadge(user)}
          <span className={badge + (user.enabled ? ' bg-emerald-spark/10 text-emerald-spark' : ' bg-error/10 text-error')}>{user.enabled ? '正常' : '已停用'}</span>
          {!user.canToggleStatus && <span className={badge + ' bg-primary/10 text-primary'}>{user.isStaffLinked ? '受保护员工' : '受保护账号'}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 text-sm">
          <span>{user.realName || user.realNameMasked || '未登记实名'} · {user.phone || user.phoneMasked || (user.hasBoundPhone ? '已绑定，号码不可读' : '未绑定手机')}</span>
          {user.phone && <button className="text-xs text-primary hover:underline" onClick={() => void copy(user.phone)}>复制手机号</button>}
        </div>
        <div className="flex flex-wrap items-center gap-x-2">
          <span className={'break-all font-mono ' + muted}>{user.id}</span>
          <button className="text-xs text-primary underline-offset-4 hover:underline" onClick={() => void copy(user.id)}>复制 ID</button>
        </div>
      </div>
    </div>
    <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-outline-variant/40 pt-3 sm:grid-cols-4">
      {[
        ['累计订单', stats.orderCount + ' 笔'], ['累计实付', money(stats.paidFen)],
        ['累计已退', money(stats.refundedFen)], ['乘车人 / 工单', stats.travellerCount + ' 位 / ' + stats.supportTicketCount + ' 条'],
      ].map(([label, value]) => <div key={label} className="rounded-lg bg-surface-container/60 px-3 py-2">
        <dt className={muted}>{label}</dt><dd className="font-semibold tabular-nums">{value}</dd>
      </div>)}
    </dl>
  </div>;
}

export default function LongaoUsers() {
  const { api } = useLongaoAuth();
  const [draft, setDraft] = useState(initial);
  const [filters, setFilters] = useState(initial);
  const [rows, setRows] = useState<AdminUser[]>([]);
  const [cursor, setCursor] = useState('');
  const [truncated, setTruncated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copyNotice, setCopyNotice] = useState('');
  const [selected, select] = useState('');
  const epoch = useRef(0);
  const load = useCallback(async (after = '') => {
    const n = ++epoch.current;
    setBusy(true);
    setError('');
    setCopyNotice('');
    if (!after) {
      setRows([]);
      setCursor('');
      setTruncated(false);
    }
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value.trim()) params.set(key, value.trim());
    if (after) params.set('cursor', after);
    try {
      const page = await api.request<Page<AdminUser> & { truncated: boolean }>('/admin/users?' + params);
      if (n !== epoch.current) return;
      setRows(previous => after ? [...previous, ...page.items] : page.items);
      setCursor(page.nextCursor || '');
      setTruncated(page.truncated);
    } catch (err) {
      if (n === epoch.current) setError(err instanceof Error ? err.message : '用户列表读取失败');
    } finally {
      if (n === epoch.current) setBusy(false);
    }
  }, [api, filters]);
  useEffect(() => {
    const requestEpoch = epoch;
    void load();
    return () => { requestEpoch.current++; };
  }, [load]);
  async function copyPhone(phone: string) {
    const requestEpoch = epoch.current;
    try {
      await navigator.clipboard.writeText(phone);
      if (requestEpoch === epoch.current) setCopyNotice('手机号已复制');
    } catch {
      if (requestEpoch === epoch.current) setCopyNotice('无法访问剪贴板，可手动复制');
    }
  }
  const metrics = [
    { label: '当前已加载用户', value: rows.length, unit: '人' },
    { label: '正常账号', value: rows.filter(row => row.enabled).length, unit: '人' },
    { label: '已绑定手机', value: rows.filter(row => row.hasBoundPhone).length, unit: '人' },
    { label: '已加载用户累计实付', value: money(rows.reduce((sum, row) => sum + row.paidFen, 0)) },
  ];
  const canReset = Object.values(draft).some(Boolean) || Object.values(filters).some(Boolean);
  return <>
    <BusinessHeading title="用户管理" description="查询司机和乘客账号、出行记录与售后。">
      <button className={secondaryButton} disabled={busy} onClick={() => void load()}>刷新</button>
    </BusinessHeading>
    <dl aria-label="已加载用户概览" className="grid grid-cols-2 gap-4 lg:grid-cols-4 mb-6">
      {metrics.map(({ label, value, unit }) => <div key={label} className={panel + ' !p-4'}>
        <dt className={muted}>{label}</dt>
        <dd className={'mt-2 text-xl font-semibold tabular-nums ' + (unit ? 'text-on-surface' : 'text-emerald-spark')}>
          {value}{unit && <span className={'ml-1 ' + muted}>{unit}</span>}
        </dd>
      </div>)}
    </dl>
    <form className={panel + ' mb-5 flex flex-wrap items-end gap-4'} onSubmit={e => {
      e.preventDefault();
      setFilters({ ...draft });
    }}>
      <label className={filterLabel + ' min-w-64 flex-1'}>
        <span>搜索用户</span>
        <input className={field} maxLength={80} value={draft.q} placeholder="搜索昵称 / 姓名 / 手机后4位 / 订单号 / 用户ID"
          onChange={e => setDraft({ ...draft, q: e.target.value })} />
      </label>
      <label className={filterLabel + ' min-w-36'}>
        <span>账号状态</span>
        <select className={field} value={draft.status} onChange={e => setDraft({ ...draft, status: e.target.value })}>
          <option value="">全部</option><option value="ENABLED">正常</option><option value="DISABLED">已停用</option>
        </select>
      </label>
      <label className={filterLabel + ' min-w-36'}>
        <span>手机绑定</span>
        <select className={field} value={draft.phoneBound} onChange={e => setDraft({ ...draft, phoneBound: e.target.value })}>
          <option value="">全部</option><option value="BOUND">已绑定</option><option value="UNBOUND">未绑定</option>
        </select>
      </label>
      <label className={filterLabel + ' min-w-36'}>
        <span>用户身份</span>
        <select className={field} value={draft.role} onChange={e => setDraft({ ...draft, role: e.target.value })}>
          <option value="">全部身份</option>
          <option value="PASSENGER">普通乘客</option>
          <option value="DRIVER">司机</option>
        </select>
      </label>
      <div className="flex gap-2">
        <button className={primaryButton}>查询</button>
        <button type="button" className={secondaryButton} disabled={!canReset} onClick={() => {
          setDraft(initial);
          setFilters({ ...initial });
        }}>重置</button>
      </div>
    </form>
    {error && <p role="alert" className="mb-4 rounded-xl border border-error/30 bg-error/5 px-4 py-3 text-sm text-error">{error}</p>}
    {copyNotice && <p role="status" className="mb-3 text-sm text-primary">{copyNotice}</p>}
    <BusinessTable headings={['用户', '手机', '账号状态', '订单 / 实付', '最近下单', '操作']}
      empty={!rows.length ? busy ? '正在读取…' : truncated ? '本批记录无匹配用户' : '暂无匹配用户' : undefined}>
      {rows.map(row => <tr key={row.id}>
        <td className="min-w-[200px]">
          <div className="flex items-center gap-3">
            {avatar(row, 'size-9')}
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-on-surface">{row.nickname || '未设置昵称'}</span>
                {identityBadge(row)}
              </div>
              <div className={'mt-1 whitespace-nowrap ' + muted}>{row.realName || row.realNameMasked || '未登记实名'} · {row.travellerCount} 位乘车人</div>
            </div>
          </div>
        </td>
        <td className="whitespace-nowrap font-mono text-sm">
          {row.hasBoundPhone ? row.phone || row.phoneMasked || '已绑定，号码不可读' :
            <span className={badge + ' bg-surface-container-high text-on-surface-variant'}>未绑定</span>}
          {row.phone && <button className="ml-2 font-sans text-xs text-primary hover:underline"
            aria-label="复制账号手机号" onClick={() => void copyPhone(row.phone)}>复制</button>}
        </td>
        <td className="whitespace-nowrap">
          <span className={badge + (row.enabled ? ' bg-emerald-spark/10 text-emerald-spark' : ' bg-error/10 text-error')}>
            <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />{row.enabled ? '正常' : '已停用'}
          </span>
          {row.isStaffLinked && <span className={badge + ' ml-1 bg-primary/10 text-primary'}>内部员工</span>}
        </td>
        <td className="whitespace-nowrap tabular-nums">
          <strong className="font-semibold">{money(row.paidFen)}</strong>
          <small className={'mt-1 block ' + muted}>{row.orderCount} 笔订单{row.refundedFen > 0 && ' · 已退 ' + money(row.refundedFen)}</small>
        </td>
        <td className={'whitespace-nowrap tabular-nums ' + muted}>{chinaTime(row.lastOrderAt || '')}</td>
        <td className="whitespace-nowrap text-right">
          <button className="inline-flex min-h-9 items-center rounded-lg px-3 py-1.5 text-sm font-medium text-primary transition hover:bg-primary/10"
            onClick={() => select(row.id)}>查看详情</button>
        </td>
      </tr>)}
    </BusinessTable>
    {(truncated || cursor) && <div className={footer}>
      {truncated && <p>已达到本次搜索范围，可继续加载或缩小搜索条件。</p>}
      {cursor && <button className={secondaryButton + ' ml-auto'} disabled={busy} onClick={() => void load(cursor)}>加载更多</button>}
    </div>}
    {selected && <UserDetailModal key={selected} id={selected} renderSummary={renderUserSummary} close={() => select('')} changed={() => void load()} />}
  </>;
}
