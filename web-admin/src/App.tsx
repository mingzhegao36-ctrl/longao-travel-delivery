import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { ThemeProvider } from '@/components/theme-provider';
import { LongaoAuthProvider } from '@/hooks/LongaoAuthProvider';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { firstBusinessPath } from '@/lib/longao-business';
const Auth = lazy(() => import('./pages/Auth'));
const LongaoBusiness = lazy(() => import('./pages/admin/LongaoBusiness'));
const NotFound = lazy(() => import('./pages/NotFound'));

function AdminPage({ children }: { children: React.ReactNode }) {
  const { me, loading } = useLongaoAuth();
  const location = useLocation();
  if (loading) return <p role="status" className="p-6">正在检查登录状态…</p>;
  if (!me) return <Navigate to="/auth" replace state={{ from: location.pathname + location.search }} />;
  return <>{children}</>;
}
function Landing() {
  const { me } = useLongaoAuth();
  return <Navigate to={firstBusinessPath(me)} replace />;
}
export default function App() {
  return <ThemeProvider defaultTheme="light" storageKey="vite-ui-theme">
    <LongaoAuthProvider>
      <BrowserRouter>
        <Suspense fallback={<p role="status" className="p-6">加载中…</p>}>
          <Routes>
            <Route path="/auth" element={<Auth />} />
            <Route path="/" element={<AdminPage><Landing /></AdminPage>} />
            <Route path="/admin" element={<AdminPage><Landing /></AdminPage>} />
            <Route path="/admin/bookings" element={<Navigate to="/admin/orders" replace />} />
            <Route path="/admin/longao-bus" element={<Navigate to="/admin/schedules" replace />} />
            <Route path="/profile" element={<Navigate to="/admin/security" replace />} />
            <Route path="/admin/:page" element={<AdminPage><LongaoBusiness /></AdminPage>} />
            <Route path="/search" element={<Navigate to="/" replace />} />
            <Route path="/my-bookings" element={<Navigate to="/" replace />} />
            <Route path="/wallet" element={<Navigate to="/" replace />} />
            <Route path="/driver" element={<Navigate to="/" replace />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </LongaoAuthProvider>
  </ThemeProvider>;
}
