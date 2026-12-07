import { ChevronDown, CircleUserRound } from 'lucide-react';
import { AdminPageIcon } from '@/components/BusinessUI';
import { useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { SwiftBusLogo } from '@/components/SwiftBusLogo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { businessPages, canOpenBusiness } from '@/lib/longao-business';

export function AdminLayout({ children }: { children: ReactNode }) {
  const { me, signOut, error: sessionError } = useLongaoAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pages = businessPages.filter(page => canOpenBusiness(me, page.key));
  const currentPage = pages.find(page => location.pathname.replace(/\/$/, '') === '/admin/' + page.key);
  const groups = [...new Set(pages.map(page => page.group))];
  async function logout() {
    setBusy(true);
    setError('');
    try {
      await signOut();
      navigate('/auth', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : '退出未完成，请重试。');
    } finally {
      setBusy(false);
    }
  }
  return <div className="min-h-screen bg-background text-on-background font-body-md bg-[radial-gradient(circle_at_50%_0%,_hsl(var(--surface-low))_0%,_hsl(var(--canvas))_100%)]">
    <a href="#business-content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:bg-surface focus:p-3">跳到管理内容</a>
    <header className="fixed inset-x-0 top-0 z-50 flex h-16 items-center justify-between border-b border-outline-variant bg-surface/80 px-4 backdrop-blur-xl shadow-lg md:left-64 md:px-8">
      <div className="flex min-w-0 items-center gap-1.5 lg:gap-3">
        <button type="button" aria-label="展开管理菜单" aria-expanded={mobileOpen} aria-controls="admin-navigation" onClick={() => setMobileOpen(!mobileOpen)} className="min-h-11 min-w-11 rounded-lg border border-outline-variant md:hidden">菜单</button>
        <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
          <span className="truncate text-sm font-bold lg:text-xl">龙奥出行管理后台</span>
          {currentPage && <span className="flex sm:border-l sm:border-outline-variant/50 sm:pl-3">
            <span className="whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">{currentPage.label}</span>
          </span>}
        </div>
      </div>
      <div className="flex min-w-0 items-center gap-1.5 lg:gap-3">
        <ThemeToggle />
        <div className="relative">
          <button type="button" aria-label="管理账户菜单" aria-expanded={profileOpen} aria-controls="profile-menu" onClick={() => setProfileOpen(!profileOpen)} className="flex min-h-11 items-center gap-2 rounded-full border border-transparent p-1 pr-3 hover:border-outline-variant hover:bg-surface-container-high">
            <CircleUserRound aria-hidden="true" className="h-8 w-8 rounded-full bg-primary/10 p-1 text-primary" />
            <span className="hidden text-left lg:block"><span className="block font-label-sm text-label-sm leading-none">{me?.principal.displayName || '管理员'}</span><span className="text-[10px] text-on-surface-variant">管理账户</span></span>
            <ChevronDown size={16} aria-hidden="true" className="hidden sm:block" />
          </button>
          {profileOpen && <div id="profile-menu" className="absolute right-0 mt-2 w-52 rounded-xl border border-outline-variant bg-surface-container-high p-2 shadow-2xl" onKeyDown={event => { if (event.key === 'Escape') setProfileOpen(false); }}>
            <Link to="/admin/security" onClick={() => setProfileOpen(false)} className="block rounded-lg px-3 py-3 text-sm hover:bg-primary/10">个人安全</Link>
            <button type="button" disabled={busy} onClick={logout} className="min-h-11 w-full rounded-lg px-3 text-left text-sm text-error hover:bg-error/10 disabled:opacity-50">{busy ? '退出中…' : '退出登录'}</button>
          </div>}
        </div>
      </div>
    </header>
    {mobileOpen && <button className="fixed inset-0 z-40 bg-black/40 md:hidden" aria-label="收起管理菜单" onClick={() => setMobileOpen(false)} />}
    <aside id="admin-navigation" aria-label="管理菜单" className={`${mobileOpen ? 'flex' : 'hidden'} fixed bottom-0 left-0 top-16 z-50 w-64 flex-col border-r border-outline-variant bg-midnight-indigo p-6 shadow-2xl md:top-0 md:flex`}>
      <Link to="/" onClick={() => setMobileOpen(false)} className="mb-8 mt-1"><SwiftBusLogo size="md" /><p className="pl-11 font-label-sm text-[10px] uppercase tracking-widest text-on-surface-variant">运营管理平台</p></Link>
      <nav className="admin-nav-scroll flex-1 overflow-y-auto pb-4">
        {groups.map(group => <section key={group} className="mb-4">
          <h2 className="mb-3 px-2 text-[10px] font-label-sm tracking-widest text-on-surface-variant">{group}</h2>
          <ul className="space-y-1">
            {pages.filter(page => page.group === group).map(page => {
              const path = '/admin/' + page.key;
              const active = location.pathname === path;
              return <li key={page.key}><Link to={path} onClick={() => setMobileOpen(false)} aria-current={active ? 'page' : undefined}
                className={`flex items-center gap-4 rounded-xl px-4 py-2.5 font-medium transition-colors ${active ? 'bg-primary-container/10 text-primary border-r-4 border-primary' : 'text-on-surface-variant hover:bg-surface-container-high'}`}><AdminPageIcon page={page.key} /><span>{page.label}</span></Link></li>;
            })}
          </ul>
        </section>)}
      </nav>
    </aside>
    <main id="business-content" className="relative z-10 min-w-0 px-6 pb-12 pt-24 md:ml-64 md:px-8" tabIndex={-1}>
      {(error || sessionError) && <p role="alert" className="mb-4 rounded-lg border border-error/40 p-3 text-sm text-error">{error || sessionError}</p>}
      {children}
    </main>
  </div>;
}
