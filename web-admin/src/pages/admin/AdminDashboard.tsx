import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { canOpenBusiness } from '@/lib/longao-business';
import { BusinessHeading, StatusBanner, AdminPageIcon, panel, secondaryButton } from '@/components/BusinessUI';
import { chinaTime, money } from '@/lib/longao/types';

interface OverviewMetrics {
  orders: number | null;
  netPaidFen: number | null;
  vehicles: number | null;
  routes: number | null;
  users: number | null;
  drivers: number | null;
  scope: 'PLATFORM' | 'AUTHORIZED_TRIPS';
  generatedAt: string;
}
const shortcuts = [
  ['orders', '订单管理', '查询订单和支付状态', 'text-primary bg-primary/10'],
  ['refunds', '退款管理', '审核申请与核对退款', 'text-amber-700 dark:text-amber-300 bg-amber-500/10'],
  ['users', '用户管理', '查看用户资料与出行记录', 'text-primary bg-primary/10'],
  ['mini-home', '小程序首页', '设置首页入口与推荐线路', 'text-violet-700 dark:text-violet-300 bg-violet-500/10'],
  ['schedules', '班次管理', '查看班次与发车安排', 'text-primary bg-primary/10'],
  ['routes', '线路管理', '维护线路与沿途站点', 'text-teal-700 dark:text-teal-300 bg-teal-500/10'],
  ['buses', '车辆管理', '维护车辆档案与排班约束', 'text-teal-700 dark:text-teal-300 bg-teal-500/10'],
  ['drivers', '司机管理', '查看司机与绑定邀请', 'text-violet-700 dark:text-violet-300 bg-violet-500/10'],
  ['support', '客服工单', '查看和回复乘客工单', 'text-amber-700 dark:text-amber-300 bg-amber-500/10'],
  ['security', '账号安全', '管理登录会话与密码', 'text-primary bg-primary/10'],
] as const;

export default function AdminDashboard() {
  const { api, me } = useLongaoAuth();
  const [metrics, setMetrics] = useState<OverviewMetrics>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setMetrics(undefined);
    setError('');
    void api.request<OverviewMetrics>('/admin/overview').then(value => {
      if (active) setMetrics(value);
    }).catch(err => {
      if (active) setError(err instanceof Error ? err.message : '统计读取失败，请刷新重试。');
    });
    return () => { active = false; };
  }, [api, me, revision]);
  const cards = [
    ['orders', '已付票款（扣已退）', metrics?.netPaidFen == null ? '—' : money(metrics.netPaidFen)],
    ['orders', '订单总数', metrics?.orders],
    ['users', '用户数量', metrics?.users],
    ['buses', '车辆总数', metrics?.vehicles],
    ['routes', '线路覆盖', metrics?.routes],
    ['drivers', '司机团队', metrics?.drivers],
  ] as const;
  const arrow = <ArrowRight aria-hidden="true" size={17} className="shrink-0 text-primary/70 transition-transform motion-safe:group-hover:translate-x-1" />;
  return <>
    <BusinessHeading title="运营总览" description="查看订单、车辆和线路的运营概况。订单与票款按直通车累计统计。">
      <div className="flex flex-wrap items-center gap-3">
        {metrics && <small className="tabular-nums text-on-surface-variant">最近更新 {chinaTime(metrics.generatedAt)}</small>}
        <button className={secondaryButton} disabled={!metrics && !error} onClick={() => setRevision(value => value + 1)}>刷新统计</button>
      </div>
    </BusinessHeading>
    {error && <StatusBanner tone="error" className="mb-5">{error}</StatusBanner>}
    <div className="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {cards.map(([key, title, value], index) => {
        const linked = canOpenBusiness(me, key);
        const card = <>
          <div className="flex items-center justify-between gap-3"><span className="text-sm font-medium text-on-surface-variant">{title}</span>{linked && arrow}</div>
          <p className={'mt-3 text-3xl font-semibold tracking-tight tabular-nums ' + (index === 0 ? 'text-primary' : 'text-on-surface')}>{value ?? '—'}</p>
        </>;
        return linked
          ? <Link key={title} to={'/admin/' + key} className={panel + ' group transition hover:border-primary/40'}>{card}</Link>
          : <div key={title} className={panel}>{card}</div>;
      })}
    </div>
    <h2 className="mb-4 text-xl font-semibold text-on-surface">快捷入口</h2>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {shortcuts.filter(([key]) => canOpenBusiness(me, key)).map(([key, title, description, color]) =>
        <Link key={key} to={'/admin/' + key} className={panel + ' group flex items-start gap-3 transition hover:border-primary/40'}>
          <span className={'shrink-0 rounded-full p-2.5 ' + color}><AdminPageIcon page={key} /></span>
          <div className="min-w-0 flex-1"><h3 className="font-semibold">{title}</h3><p className="mt-1 text-sm text-on-surface-variant">{description}</p></div>
          {arrow}
        </Link>)}
    </div>
  </>;
}
