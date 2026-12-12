import { useParams } from 'react-router-dom';
import { AdminLayout } from '@/components/AdminLayout';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { canOpenBusiness } from '@/lib/longao-business';
import MiniHome from './MiniHome';
import AdminDashboard from './AdminDashboard';
import Fleet from './ManageFleet';
import LongaoUsers from './LongaoUsers';
import LongaoOrders from './LongaoOrders';
import LongaoRefunds from './LongaoRefunds';
import LongaoCatalog from './LongaoCatalog';
import LongaoTools from './LongaoTools';
import LongaoRules from './LongaoRules';
import LongaoSchedule from './LongaoSchedule';
import JourneyCare from './JourneyCare';
import Partners from './Partners';
import LongaoContent from './LongaoContent';
import LongaoSupport from './LongaoSupport';

export default function LongaoBusiness() {
  const { page = 'overview' } = useParams();
  const { me } = useLongaoAuth();
  if (!canOpenBusiness(me, page)) return <AdminLayout><p role="alert">当前账号没有此页面的访问权限。</p></AdminLayout>;
  if (page === 'mini-home') return <MiniHome />;
  return <AdminLayout>
    {page === 'overview' && <AdminDashboard />}
    {page === 'buses' && <Fleet />}
    {page === 'users' && <LongaoUsers key={[me?.principal.staffId, me?.principal.authVersion, me?.principal.permissionsVersion].join('/')} />}
    {page === 'orders' && <LongaoOrders key={page} />}
    {page === 'refunds' && <LongaoRefunds />}
    {page === 'routes' && <LongaoCatalog key={page} kind="routes" />}
    {page === 'schedules' && <LongaoCatalog key={page} kind="trips" />}
    {page === 'rules' && <LongaoRules />}
    {page === 'batch-schedules' && <LongaoSchedule />}
    {page === 'journey-care' && <JourneyCare />}
    {page === 'partners' && <Partners key={me?.principal.staffId} />}
    {page === 'content' && <LongaoContent />}
    {page === 'support' && <LongaoSupport />}
    {['drivers', 'security', 'system'].includes(page) && <LongaoTools key={page} page={page} />}
  </AdminLayout>;
}
