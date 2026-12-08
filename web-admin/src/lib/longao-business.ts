import type { Me as StaffMe } from './longao/staff-api';
export type { Me as StaffMe, StaffApi } from './longao/staff-api';

const otherPages = [
  { key: 'overview', label: '工作台', group: '总览', codes: [], platform: false },
  { key: 'orders', label: '订单管理', group: '业务管理', codes: ['admin.orders.read'], platform: false },
  { key: 'refunds', label: '退款管理', group: '业务管理', codes: ['admin.refunds.read', 'admin.refunds.apply', 'admin.refunds.review', 'admin.refunds.execute'], platform: false },
  { key: 'users', label: '用户管理', group: '业务管理', codes: ['admin.support'], platform: true },
  { key: 'mini-home', label: '小程序首页', group: '业务管理', codes: ['admin.content.publish'], platform: true },
  { key: 'buses', label: '车辆', group: '车辆与人员', codes: ['admin.catalog'], platform: true },
  { key: 'drivers', label: '司机', group: '车辆与人员', codes: ['admin.checkin.configure'], platform: true },
  { key: 'rules', label: '售票规则', group: '运营配置', codes: ['admin.catalog'], platform: true },
  { key: 'content', label: '运营内容', group: '运营配置', codes: ['admin.content.publish'], platform: true },
  { key: 'support', label: '客服工单', group: '订单与售后', codes: ['admin.support'], platform: true },
  { key: 'journey-care', label: '途中售后', group: '订单与售后', codes: ['admin.support', 'admin.refunds.execute'], platform: false },
  { key: 'security', label: '个人安全', group: '系统管理', codes: [], platform: false },
  { key: 'system', label: '服务状态', group: '系统管理', codes: [], platform: false },
];
export function canOpenBusiness(me: StaffMe | null, key: string): boolean {
  if (me?.shuttleMenu?.some(page => page.key === key)) return true;
  const page = otherPages.find(item => item.key === key);
  if (!me || !page) return false;
  if (key === 'users') {
    return ['admin.orders.read', 'admin.support'].every(code => me.principal.grants.some(grant =>
      grant.role === 'ADMIN' && grant.permission === code && grant.scope.kind === 'PLATFORM' && grant.scope.id === '*'));
  }
  if (!page.codes.length) return true;
  return me.principal.grants.some(grant => grant.role === 'ADMIN'
    && page.codes.includes(grant.permission)
    && ((grant.scope.kind === 'PLATFORM' && grant.scope.id === '*')
      || (!page.platform && grant.scope.kind === 'TRIP')));
}
export function firstBusinessPath(me: StaffMe | null): string {
  return '/admin/' + (canOpenBusiness(me, 'overview') ? 'overview' : 'security');
}

export function businessPages(me: StaffMe | null) {
  const pages = otherPages.filter(page => canOpenBusiness(me, page.key)).map(page => ({
    ...page, path: '/admin/' + page.key,
  }));
  const shuttle = (me?.shuttleMenu ?? []).map(page => ({ ...page, path: page.path.replace('/admin/shuttle/', '/admin/'), group: '旅游直通车' }));
  return [...pages.filter(page => page.group === '总览'), ...shuttle, ...pages.filter(page => page.group !== '总览')];
}
