import type { Me as StaffMe } from './longao/staff-api';
export type { Me as StaffMe, StaffApi } from './longao/staff-api';

export const businessPages = [
  { key: 'overview', label: '工作台', group: '总览', codes: [], platform: false },
  { key: 'orders', label: '订单管理', group: '业务管理', codes: ['admin.orders.read'], platform: false },
  { key: 'refunds', label: '退款管理', group: '业务管理', codes: ['admin.refunds.read', 'admin.refunds.apply', 'admin.refunds.review', 'admin.refunds.execute'], platform: false },
  { key: 'users', label: '用户管理', group: '业务管理', codes: ['admin.support'], platform: true },
  { key: 'mini-home', label: '小程序首页', group: '业务管理', codes: ['admin.content.publish'], platform: true },
  { key: 'schedules', label: '班次管理', group: '业务管理', codes: ['admin.catalog'], platform: true },
  { key: 'batch-schedules', label: '批量排班', group: '业务管理', codes: ['admin.catalog'], platform: true },
  { key: 'routes', label: '线路管理', group: '业务管理', codes: ['admin.catalog'], platform: true },
  { key: 'buses', label: '车辆', group: '车辆与人员', codes: ['admin.catalog'], platform: true },
  { key: 'drivers', label: '司机', group: '车辆与人员', codes: ['admin.checkin.configure'], platform: true },
  { key: 'stations', label: '站点管理', group: '运营配置', codes: ['admin.catalog'], platform: true },
  { key: 'rules', label: '售票规则', group: '运营配置', codes: ['admin.catalog'], platform: true },
  { key: 'content', label: '运营内容', group: '运营配置', codes: ['admin.content.publish'], platform: true },
  { key: 'support', label: '客服工单', group: '订单与售后', codes: ['admin.support'], platform: true },
  { key: 'journey-care', label: '途中售后', group: '订单与售后', codes: ['admin.support', 'admin.refunds.execute'], platform: false },
  { key: 'security', label: '个人安全', group: '系统管理', codes: [], platform: false },
  { key: 'system', label: '服务状态', group: '系统管理', codes: [], platform: false },
];
export function canOpenBusiness(me: StaffMe | null, key: string): boolean {
  const page = businessPages.find(item => item.key === key);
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
  return '/admin/' + (businessPages.find(page => canOpenBusiness(me, page.key))?.key || 'security');
}
