import { field, StatusBanner } from '@/components/BusinessUI';
import { useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { firstBusinessPath } from '@/lib/longao-business';

export default function Auth() {
  const { me, loading, api, error: sessionError, signIn } = useLongaoAuth();
  const location = useLocation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const from = location.state?.from;
  const destination = typeof from === 'string' && /^\/admin(?:\/|\?|$)/.test(from)
    ? from : firstBusinessPath(me);
  if (loading) return <p role="status" className="p-6">正在检查登录状态…</p>;
  if (me) return <Navigate to={destination} replace />;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (!/^[a-z0-9._-]{3,32}$/.test(username.trim())) {
      setError('请输入有效的员工账号。');
      return;
    }
    setBusy(true);
    try {
      await signIn(username.trim(), password);
      setPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录未完成，请重试。');
    } finally {
      setBusy(false);
    }
  }
  return <main className="flex min-h-screen items-center justify-center bg-background bg-[radial-gradient(ellipse_at_24%_16%,hsl(var(--primary)/0.11),transparent_56%)] p-4 font-body-md text-on-surface">
    <section aria-labelledby="login-title" className="w-full max-w-[420px] rounded-2xl border border-outline-variant/50 bg-surface/95 p-7 shadow-[0_18px_65px_-30px_hsl(var(--primary)/0.35)] sm:p-9">
      <div className="mb-8 text-center">
        <img src="/logos/longao-mark.png" alt="龙奥出行" className="mx-auto mb-4 h-16 w-16 object-contain" />
        <h1 id="login-title" className="text-2xl font-bold">龙奥出行管理后台</h1>
        <p className="mt-2 text-sm text-on-surface-variant">使用龙奥员工账号管理小程序业务</p>
      </div>
      {(error || sessionError) && <StatusBanner tone="error" id="login-error" className="mb-5">{error || sessionError}</StatusBanner>}
      <form onSubmit={submit} className="flex flex-col gap-5" aria-describedby={error || sessionError ? 'login-error' : undefined}>
        <div className="flex flex-col gap-2">
          <label htmlFor="admin-username" className="text-sm font-medium">员工账号</label>
          <input id="admin-username" name="username" autoComplete="username" autoCapitalize="none" value={username} onChange={event => setUsername(event.target.value)} required disabled={busy}
            className={field} />
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="admin-password" className="text-sm font-medium">密码</label>
          <input id="admin-password" name="password" type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required disabled={busy}
            className={field} />
        </div>
        <button type="submit" disabled={busy || !api} className="min-h-11 w-full rounded-lg bg-primary px-4 py-3 font-semibold text-primary-foreground disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
          {busy ? '正在登录…' : '登录管理后台'}
        </button>
      </form>
    </section>
  </main>;
}
