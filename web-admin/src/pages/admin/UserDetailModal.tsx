import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BusinessModal, BusinessTable, field, panel, primaryButton, secondaryButton, StatusBadge } from '@/components/BusinessUI';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { chinaTime, money, refundKindLabel, status, documentTypeLabel, type AdminUserDetail } from '@/lib/longao/types';

const identity: Record<string, string> = {
  MATCHED: '已核验', UNVERIFIED: '未核验', PENDING: '核验中', EXPIRED: '已过期', UNKNOWN: '待核对', MISMATCH: '不匹配',
};
const linkStyle = 'text-primary underline-offset-4 hover:underline';
const tabs = [
  { key: 'orders', label: '出行与售后' },
  { key: 'manage', label: '资料与启停' },
] as const;
type Tab = typeof tabs[number]['key'];
const muted = 'text-xs text-on-surface-variant';
const pill = 'inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ';
const neutral = 'bg-surface-container-high text-on-surface-variant';
const good = 'bg-emerald-spark/10 text-emerald-spark';
const danger = 'bg-error/10 text-error';
const accent = 'bg-primary/10 text-primary';
const card = 'flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-outline-variant/40 px-4 py-3 text-sm';
const empty = 'rounded-xl bg-surface-container/40 p-5 text-center text-sm text-on-surface-variant';
const formLabel = 'block space-y-2 text-sm font-medium';

function Reason({ value, change }: { value: string; change(v: string): void }) {
  return <label className={formLabel}><span>操作原因（必填）</span><input className={field} value={value} maxLength={200}
    onChange={e => change(e.target.value)} placeholder="简述本次业务需要，请勿填写证件号或手机号" /></label>;
}
interface ModalProps {
  id: string;
  close(): void;
  changed(): void;
  renderSummary(detail: AdminUserDetail, copy: (value: string) => void): ReactNode;
}
export default function UserDetailModal({ id, close, changed, renderSummary }: ModalProps) {
  const { api } = useLongaoAuth();
  const [tab, setTab] = useState<Tab>('orders');
  const [detail, setDetail] = useState<AdminUserDetail>();
  const [reason, setReason] = useState('');
  const [nickname, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [action, setAction] = useState('KEEP');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const epoch = useRef(0);
  const path = '/admin/users/' + encodeURIComponent(id);
  const read = useCallback(async () => {
    const n = ++epoch.current;
    setError('');
    setDetail(undefined);
    try {
      const d = await api.request<AdminUserDetail>(path);
      if (epoch.current === n) {
        setDetail(d);
        setName('');
      }
    } catch (err) {
      if (epoch.current === n) setError(err instanceof Error ? err.message : '详情读取失败');
    }
  }, [api, path]);
  useEffect(() => {
    const requestEpoch = epoch;
    void read();
    return () => { requestEpoch.current++; };
  }, [read]);
  async function post(op: 'profile' | 'status') {
    if (!detail || locked.current) return;
    const explanation = reason.trim();
    if (!explanation) return setError('请填写操作原因');
    if (op === 'profile' && action === 'SET' && !/^1[3-9]\d{9}$/.test(phone)) return setError('请输入11位大陆手机号');
    if (op === 'status' && !window.confirm(detail.user.enabled ? '停用账号并注销其小程序会话？' : '重新启用此账号？')) return;
    locked.current = true;
    const n = epoch.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const body = op === 'status' ? { enabled: !detail.user.enabled } : {
        version: detail.user.profileVersion, phoneAction: action,
        ...(nickname.trim() ? { nickname: nickname.trim() } : {}),
        ...(action === 'SET' ? { phone } : {}),
      };
      const d = await api.request<AdminUserDetail>(path + '/' + op, 'POST', { ...body, reason: explanation });
      if (n !== epoch.current) return;
      setDetail(d);
      setName('');
      setReason('');
      setPhone('');
      setAction('KEEP');
      setNotice('已保存');
      changed();
    } catch (err) {
      if (n === epoch.current) setError(err instanceof Error ? err.message : '操作结果未知，请重新读取详情核对');
    } finally {
      if (n === epoch.current) {
        locked.current = false;
        setBusy(false);
      }
    }
  }
  async function copy(value: string) {
    const n = epoch.current;
    try {
      await navigator.clipboard.writeText(value);
      if (n === epoch.current) setNotice('已复制');
    } catch {
      if (n === epoch.current) setError('无法访问剪贴板，可手动复制');
    }
  }
  const user = detail?.user;
  const stats = detail?.stats;
  const banner = 'rounded-xl border px-4 py-3 text-sm ';
  const titleStyle = 'mb-2 font-semibold text-on-surface';
  return <BusinessModal title="用户详情" close={() => { epoch.current++; close(); }}>
    <div className="min-w-0">
      {error && <p role="alert" className={banner + 'mb-3 border-error/30 bg-error/5 text-error'}>
        {error} <button className={linkStyle} disabled={busy} onClick={() => void read()}>刷新详情</button>
      </p>}
      {notice && <p role="status" className={banner + 'mb-3 border-primary/30 bg-primary/5 text-primary'}>{notice}</p>}
      {!detail && !error && <p>正在读取…</p>}
      {detail && user && stats && <>
        <header className="space-y-3 pb-1">
          {renderSummary(detail, copy)}
          <div role="tablist" aria-label="用户详情分类" className="grid grid-cols-2 gap-1 rounded-xl bg-surface-container-high p-1">
            {tabs.map(({ key, label }, index) => <button key={key} role="tab" id={id + '-tab-' + key}
              aria-selected={tab === key} aria-controls={id + '-panel-' + key} tabIndex={tab === key ? 0 : -1}
              className={'rounded-lg py-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-primary '
                + (tab === key ? 'bg-surface text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface')}
              onClick={() => setTab(key)} onKeyDown={event => {
                const positions: Record<string, number> = {
                  ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
                  Home: 0, End: tabs.length - 1,
                };
                const next = positions[event.key];
                if (next === undefined) return;
                event.preventDefault();
                setTab(tabs[next].key);
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
              }}>{label}</button>)}
          </div>
        </header>
        {tabs.map(({ key }) => <section key={key} role="tabpanel" id={id + '-panel-' + key} hidden={tab !== key}
          aria-labelledby={id + '-tab-' + key} tabIndex={0} className="min-w-0 space-y-5 pt-3">
          {tab === key && key === 'orders' && <>
            <div className="[&_td]:whitespace-nowrap"><h3 className={titleStyle}>名下乘车人</h3>
              {!!detail.stats.unreadableTravellerCount && <p className="text-sm text-on-surface-variant">
                有 {detail.stats.unreadableTravellerCount} 条乘车人资料暂不可读
              </p>}
              <BusinessTable headings={['身份', '姓名', '手机号', '证件 / 尾号', '核验', '锁定']} empty={!detail.travellers.length && !detail.stats.unreadableTravellerCount ? '暂无乘车人' : undefined}>
                {detail.travellers.map(t => <tr key={t.id}>
                  <td><span className={pill + (t.isSelf ? accent : neutral)}>{t.isSelf ? '本人' : '同行人'}</span></td>
                  <td>{t.name || t.nameMasked}</td>
                  <td className="font-mono">{t.phone || '—'}
                    {t.phone && <button className={'ml-2 font-sans text-xs ' + linkStyle} aria-label="复制乘车人手机号"
                      onClick={() => void copy(t.phone)}>复制</button>}
                  </td>
                  <td>{documentTypeLabel(t.documentType)} {t.documentNumberMasked}</td>
                  <td><span className={pill + (t.identityState === 'MATCHED' ? good : t.identityState === 'MISMATCH' ? danger : neutral)}>
                    {t.identityState ? identity[t.identityState] || t.identityState : '—'}
                  </span></td>
                  <td><span className={pill + (t.locked ? accent : neutral)}>{t.locked ? '已锁定' : '未锁定'}</span></td>
                </tr>)}
              </BusinessTable>
            </div>
            <div className="space-y-2"><h3 className={titleStyle}>最近订单（最多50笔）</h3>
              {!detail.orders.length && <p className={empty}>暂无订单</p>}
              {detail.orders.map(o => <article key={o.id} className={card}>
                <div className="min-w-0 flex-[1_1_14rem] space-y-1">
                  <strong className="block break-words">{o.routeName}</strong>
                  <time className={'block ' + muted}>{chinaTime(o.departureAt)}</time>
                  <p className="font-mono text-xs break-all text-on-surface-variant">{o.orderNo}</p>
                </div>
                <div className="min-w-0 space-y-2 sm:text-right">
                  <p className="tabular-nums font-semibold">{money(o.amountDueFen)}</p>
                  <div className="flex flex-wrap gap-1 sm:justify-end">
                    <StatusBadge state={o.status}>{status(o.status)}</StatusBadge>
                    <StatusBadge state={o.paymentStatus}>{status(o.paymentStatus)}</StatusBadge>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 sm:justify-end">
                    <Link className={linkStyle} to={'/admin/orders?id=' + o.id}>查看订单</Link>
                    <Link className={linkStyle} to={'/admin/refunds?order=' + o.id}>查看退款</Link>
                  </div>
                </div>
              </article>)}
            </div>
            <div className="space-y-2"><h3 className={titleStyle}>最近退款（共{stats.refundCount}笔）</h3>
              {!detail.refunds.length && <p className={empty}>暂无退款记录</p>}
              {detail.refunds.map(r => <div key={r.id} className={card}>
                <div className="min-w-0 flex-[1_1_10rem]">
                  <strong className="font-mono text-xs break-all">{r.orderNo}</strong>
                  <small className={'block ' + muted}>{refundKindLabel(r.kind || undefined)}</small>
                </div>
                <span className="tabular-nums">{money(r.amountFen)}</span><span className={pill + neutral}>{status(r.state)}</span>
                <time className={muted}>{chinaTime(r.createdAt)}</time>
                <Link className={linkStyle} to={'/admin/refunds?order=' + r.orderId}>查看退款</Link>
              </div>)}
            </div>
            <div className="space-y-2"><h3 className={titleStyle}>最近工单（共{stats.supportTicketCount}条）</h3>
              {!detail.supportTickets.length && <p className={empty}>暂无客服工单</p>}
              {detail.supportTickets.map(t => <div key={t.id} className={card}>
                <strong className="min-w-0 flex-1 break-words">{t.subject}</strong>
                <span className={pill + (t.state === 'OPEN' ? accent : neutral)}>{status(t.state)}</span>
                <time className={muted}>{chinaTime(t.updatedAt)}</time>
                {t.orderId ? <Link className={linkStyle} to={'/admin/orders?id=' + t.orderId}>查看订单</Link>
                  : <Link className={linkStyle} to="/admin/support">客服工单</Link>}
              </div>)}
            </div>
          </>}
          {tab === key && key === 'manage' && <>
            <div className={panel + ' space-y-3'}><h3 className={titleStyle}>资料维护</h3>
              <label className={formLabel}><span>修改昵称（可选）</span>
                <input className={field} maxLength={32} value={nickname} placeholder="留空表示不修改昵称" onChange={e => setName(e.target.value)} />
              </label>
              <label className={formLabel}><span>账号手机</span>
                <select className={field} value={action} onChange={e => { setPhone(''); setAction(e.target.value); }}>
                  <option value="KEEP">保持现状</option><option value="SET">设置新手机号</option><option value="UNBIND">解绑手机号</option>
                </select>
              </label>
              {action === 'SET' && <label className={formLabel}><span>新手机号</span>
                <input className={field} type="tel" autoComplete="off" value={phone} maxLength={11} onChange={e => setPhone(e.target.value)} />
              </label>}
              <Reason value={reason} change={setReason} />
              <button className={primaryButton} disabled={busy || !reason.trim() || (action === 'KEEP' && !nickname.trim())}
                onClick={() => void post('profile')}>保存资料</button>
            </div>
            <div className="space-y-3 rounded-2xl border border-error/30 bg-error/5 p-5"><h3 className={titleStyle}>账号状态控制</h3>
              <p className="text-sm">停用将立即注销该用户的小程序登录会话，不删除历史订单与财务记录。</p>
              {!user.canToggleStatus ? <p className={muted}>管理员、本人或内部员工关联账号受保护。</p>
                : <p className={muted}>启停账号使用上方填写的操作原因。</p>}
              <button className={secondaryButton + (user.enabled ? ' border-error/40 text-error' : '')}
                disabled={busy || !reason.trim() || !user.canToggleStatus}
                onClick={() => void post('status')}>{user.enabled ? '停用账号' : '启用账号'}</button>
            </div>
          </>}
        </section>)}
      </>}
    </div>
  </BusinessModal>;
}
