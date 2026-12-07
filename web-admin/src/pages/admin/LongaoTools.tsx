import { BadgeCheck, Activity } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { type BannerNotice, StatusBanner, StatusBadge, actionLinkButton, BusinessHeading, BusinessTable, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';
import type { Session } from '@/lib/longao/staff-api';
import { StaffConfirmCodePanel } from '@/components/StaffConfirmCodePanel';
import { chinaTime } from '@/lib/longao/types';

export default function LongaoTools({ page }: { page: string }) {
  const { api, leave, me } = useLongaoAuth();
  const [drivers, setDrivers] = useState<{ accountId: string; label: string }[]>([]);
  const [phone, setPhone] = useState('');
  const [invite, setInvite] = useState<{ code: string; expiresAt: string }>();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [health, setHealth] = useState<{ label: string; state: string }[]>([]);
  const [passwords, setPasswords] = useState({ current: '', next: '', confirm: '' });
  const [message, setMessage] = useState<BannerNotice>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (page === 'drivers') void api.request<{ items: typeof drivers }>('/admin/drivers').then(value => setDrivers(value.items)).catch(err => setMessage({ tone: 'error', text: err.message }));
    if (page === 'security') void api.request<{ items: Session[] }>('/admin-auth/sessions').then(value => setSessions(value.items)).catch(err => setMessage({ tone: 'error', text: err.message }));
  }, [api, page]);
  async function run(work: () => Promise<void>) {
    setBusy(true); setMessage(undefined);
    try { await work(); } catch (err) { setMessage({ tone: 'error', text: err instanceof Error ? err.message : '操作未完成' }); }
    finally { setBusy(false); }
  }
  async function copyInvite(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setMessage({ tone: 'info', text: '邀请码已复制' });
    } catch {
      setMessage({ tone: 'error', text: '复制失败，请手动选择并复制邀请码。' });
    }
  }
  const labels = { drivers: ['司机管理', '邀请自营司机在小程序绑定身份，再为班次分配核销权限。'], security: ['个人安全', '管理当前员工账号的登录会话与密码。'], system: ['服务状态', '检查小程序业务接口的当前可用状态。'] };
  const [title, description] = labels[page] || ['管理工具', ''];
  return <>
    <BusinessHeading title={title} description={description} />
    {message && <StatusBanner tone={message.tone} className="mb-5">{message.text}</StatusBanner>}
    {page === 'drivers' && <div className="mb-6"><BusinessTable headings={['已绑定司机 / 所属车队']} empty={!drivers.length ? '暂无具备核销资格的已绑定司机' : undefined}>
      {drivers.map(driver => <tr key={driver.accountId}><td>{driver.label}</td></tr>)}
    </BusinessTable></div>}
    {page === 'drivers' && <div className="grid gap-6 lg:grid-cols-2"><form className={panel + ' space-y-5'} onSubmit={event => { event.preventDefault(); void run(async () => { setInvite(await api.request('/admin/driver-invitations', 'POST', { operatorKind: 'SELF_OPERATED', phone })); setPhone(''); }); }}>
      <h2 className="text-xl font-semibold">邀请司机</h2>
      <p className="rounded-xl bg-primary/5 p-4 text-sm">所属车队：龙奥自营车队</p>
      <label className="block space-y-2 text-sm">司机手机号<input className={field} type="tel" required pattern="1[3-9][0-9]{9}" maxLength={11} value={phone} onChange={event => setPhone(event.target.value)} /></label>
      <button className={primaryButton} disabled={busy}>生成一次性邀请码</button>
    </form><section className={panel}><BadgeCheck aria-hidden="true" className="mb-5 h-12 w-12 rounded-xl bg-primary/10 p-3 text-primary" /><h2 className="mb-4 text-xl font-semibold">小程序司机绑定</h2><p className="text-sm leading-7 text-on-surface-variant">司机在“我的 → 绑定司机身份”领取邀请。绑定后，进入班次管理指定司机和允许核销的站点。</p>{invite && <div className="mt-6 rounded-xl border border-primary/30 p-5"><div className="flex flex-wrap items-center justify-between gap-2">
        <p className="select-all break-all font-mono text-xl">{invite.code}</p>
        <button className={actionLinkButton} type="button" onClick={() => void copyInvite(invite.code)}>复制邀请码</button>
      </div><p className="mt-3 text-sm">有效至 {chinaTime(invite.expiresAt)}</p></div>}</section></div>}
    {page === 'system' && <>
      {me?.principal.role === 'ADMIN' && me.principal.grants.some(grant =>
        grant.role === 'ADMIN' && ['admin.accounts.manage', 'admin.catalog'].includes(grant.permission)
        && grant.scope.kind === 'PLATFORM' && grant.scope.id === '*')
        && <StaffConfirmCodePanel key={me.session.sessionId} api={api} />}
      <button className={primaryButton + ' mb-6'} disabled={busy} onClick={() => void run(async () => {
        const paths = [['API 服务', '/health/live'], ['数据库', '/health/ready'], ['小程序首页', '/mini/home'], ['线路目录', '/catalog/routes']];
        const values = await Promise.all(paths.map(async ([label, path]) => {
          try { await api.request(path); return { label, state: '连接正常' }; }
          catch { return { label, state: '暂不可用' }; }
        })); setHealth(values);
      })}>{busy ? '检测中…' : '检查服务状态'}</button>
      <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-4">{(health.length ? health : ['API 服务', '数据库', '小程序首页', '线路目录'].map(label => ({ label, state: '未检测' }))).map(item => <section className={panel} key={item.label}><Activity aria-hidden="true" className="mb-5 h-12 w-12 rounded-xl bg-primary/10 p-3 text-primary" /><h2 className="text-lg font-semibold">{item.label}</h2><div className="mt-3">
        <StatusBadge tone={item.state === '连接正常' ? 'ok' : item.state === '暂不可用' ? 'bad' : 'neutral'} dot>{item.state}</StatusBadge>
      </div></section>)}</div>
    </>}
    {page === 'security' && <div className="space-y-6"><BusinessTable headings={['会话', '创建时间', '最近活动', '操作']} empty={!sessions.length ? '暂无会话记录' : undefined}>{sessions.map(session => <tr key={session.sessionId}><td><StatusBadge tone={session.current ? 'info' : 'neutral'} dot>{session.current ? '当前会话' : '其他会话'}</StatusBadge></td><td className="whitespace-nowrap tabular-nums">{chinaTime(session.createdAt)}</td><td className="whitespace-nowrap tabular-nums">{chinaTime(session.lastActivityAt)}</td><td>{!session.current && <button className={actionLinkButton} disabled={busy} onClick={() => void run(async () => { await api.request('/admin-auth/sessions/' + session.sessionId + '/revoke', 'POST', {}); setSessions((await api.request<{ items: Session[] }>('/admin-auth/sessions')).items); })}>撤销会话</button>}</td></tr>)}</BusinessTable>
      <form className={panel + ' max-w-xl space-y-4'} onSubmit={event => { event.preventDefault(); void run(async () => {
        if (passwords.next.length < 15 || passwords.next.length > 128 || passwords.next !== passwords.confirm || passwords.next === passwords.current) throw new Error('新密码须为15至128位，与原密码不同，且两次输入一致。');
        try { await api.request('/admin-auth/change-password', 'POST', { currentPassword: passwords.current, newPassword: passwords.next }); leave(); }
        finally { setPasswords({ current: '', next: '', confirm: '' }); }
      }); }}><h2 className="text-xl font-semibold">修改本人密码</h2>{([['current', '当前密码'], ['next', '新密码'], ['confirm', '确认新密码']] as const).map(([key, label]) => <label key={key} className="block space-y-2 text-sm">{label}<input required type="password" autoComplete={key === 'current' ? 'current-password' : 'new-password'} className={field} value={passwords[key]} onChange={event => setPasswords({ ...passwords, [key]: event.target.value })} /></label>)}<button className={primaryButton} disabled={busy}>保存新密码并重新登录</button></form>
    </div>}
  </>;
}
