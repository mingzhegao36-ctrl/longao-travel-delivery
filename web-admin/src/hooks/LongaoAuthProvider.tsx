import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { type StaffApi, type StaffMe } from '@/lib/longao-business';
import { createStaffApi } from '@/lib/longao/staff-api';
import { LongaoAuthContext } from './longao-auth-context';

export function LongaoAuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<StaffMe | null>(null);
  const [api, setApi] = useState<StaffApi | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const client = useRef<StaffApi | null>(null);
  const generation = useRef(0);
  const authenticated = useRef(false);
  const staffId = me?.principal.staffId;
  const leave = useCallback(() => {
    authenticated.current = false;
    generation.current++;
    client.current?.clear();
    setMe(null);
  }, []);

  useEffect(() => {
    let disposed = false;
    async function initialize() {
      try {
        if (disposed) return;
        const instance = createStaffApi(() => {
          const wasAuthenticated = authenticated.current;
          leave();
          if (wasAuthenticated) setError('办公会话已失效，请重新登录。');
        });
        client.current = instance;
        setApi(instance);
        const current = await instance.me();
        if (!disposed) {
          setMe(current);
          authenticated.current = true;
          setError('');
        }
      } catch (err) {
        if (!disposed && !(err instanceof Error && 'status' in err && err.status === 401)) {
          setError(err instanceof Error ? err.message : '登录服务未连接，请刷新重试。');
        }
      } finally {
        if (!disposed) setLoading(false);
      }
    }
    void initialize();
    return () => {
      disposed = true;
      client.current?.clear();
    };
  }, [leave]);

  useEffect(() => {
    if (!staffId || !api) return;
    let lastActivity = 0;
    let focusPending = false;
    async function focus() {
      if (focusPending) return;
      focusPending = true;
      const epoch = generation.current;
      try {
        const result = await api.me();
        if (epoch === generation.current) setMe(result);
      } catch (err) {
        if (epoch === generation.current) setError(err instanceof Error ? err.message : '会话核验失败。');
      } finally {
        focusPending = false;
      }
    }
    function activity(event: Event) {
      if (!event.isTrusted || document.hidden || Date.now() - lastActivity < 30000) return;
      lastActivity = Date.now();
      void api.request('/admin-auth/activity', 'POST', { kind: 'USER_ACTION' }).catch(err => {
        setError(err instanceof Error ? err.message : '会话活动登记失败。');
      });
    }
    window.addEventListener('focus', focus);
    window.addEventListener('pointerdown', activity);
    window.addEventListener('keydown', activity);
    return () => {
      window.removeEventListener('focus', focus);
      window.removeEventListener('pointerdown', activity);
      window.removeEventListener('keydown', activity);
    };
  }, [api, staffId]);

  async function signIn(username: string, password: string) {
    if (!api) throw new Error('管理组件未加载，请刷新页面重试。');
    const epoch = ++generation.current;
    setError('');
    const result = await api.login(username, password);
    if (epoch === generation.current) {
      setMe(result);
      authenticated.current = true;
    }
  }
  async function signOut() {
    if (!api) return;
    await api.logout();
    leave();
    setError('');
  }
  return <LongaoAuthContext.Provider value={{ me, api, loading, error, signIn, signOut, leave }}>
    {children}
  </LongaoAuthContext.Provider>;
}
