import type { StaffContext } from './staff-types.js';

export type Role = 'USER' | 'MERCHANT' | 'ADMIN' | 'DRIVER';
export interface Identity {
  userProfile?: import('./account-profile.js').AccountProfile;
  id: string; name: string; roles: Role[]; permissions: string[];
  driverPaused?: boolean;
  driverRevision?: number;
  fleetKind?: 'SELF_OPERATED';
  merchantId?: string; driverId?: string; merchantApproved?: boolean; enabled: boolean;
}
export interface Principal {
  identity: Identity;
  role: Role;
  demo: boolean;
  tokenHash: string;
  staff?: StaffContext;
}
export const roleNames: Record<Role, string> = { USER: '用户', MERCHANT: '商家', ADMIN: '管理员', DRIVER: '司机' };
export const modules = [
  {key:'trip-changes-operations',title:'班次调整审批',subtitle:'提交方案与跟进乘客意向',symbol:'调',role:'ADMIN',permission:'admin.catalog'},
  {key:'trip-changes-review',title:'班次调整审核',subtitle:'独立审核与意向进度',symbol:'审',role:'ADMIN',permission:'admin.dispatch'},
  {key:'trip-changes-support',title:'班次调整协调',subtitle:'联系结果与执行前核对',symbol:'联',role:'ADMIN',permission:'admin.support'},
  {key:'trip-changes-own',title:'我的班次调整',subtitle:'查看方案并逐位登记意向',symbol:'调',role:'USER',permission:'own.orders'},
  {key:'operations-user',title:'客服与优惠',subtitle:'咨询、消息和可领优惠券',symbol:'助',role:'USER',permission:'own.support'},
  {key:'operations-content',title:'内容与运营',subtitle:'发布内容、优惠及经营数据',symbol:'营',role:'ADMIN',permission:'admin.catalog'},
  {key:'fulfillment-admin',title:'履约完成确认',subtitle:'异常处理与完成验收',symbol:'成',role:'ADMIN',permission:'admin.dispatch'},
  {key:'fulfillment-merchant',title:'承运接拒单',subtitle:'确认承接与履约状态',symbol:'接',role:'MERCHANT',permission:'merchant.dispatch'},
  {key:'fulfillment-driver',title:'司机履约报告',subtitle:'发车与完成报告',symbol:'报',role:'DRIVER',permission:'driver.tasks'},
  {key:'suspensions-operations',title:'停运与异常',subtitle:'影响清单与整班停运',symbol:'停',role:'ADMIN',permission:'admin.catalog'},
  {key:'suspensions-dispatch',title:'停运处理',subtitle:'班次停运与排班释放',symbol:'停',role:'ADMIN',permission:'admin.dispatch'},
  {key:'suspensions-finance',title:'停运退款',subtitle:'原路退款与结果核对',symbol:'款',role:'ADMIN',permission:'admin.refunds.execute'},
  {key:'suspensions-support',title:'停运联系',subtitle:'联系待办与异常协调',symbol:'联',role:'ADMIN',permission:'admin.support'},
  {key:'suspensions-own',title:'我的停运处理',subtitle:'停运及退款进度',symbol:'停',role:'USER',permission:'own.orders'},
  {key:'suspensions-driver',title:'任务停运通知',subtitle:'停运记录与任务状态',symbol:'停',role:'DRIVER',permission:'driver.tasks'},
  {key:'suspensions-merchant',title:'承运停运记录',subtitle:'所属班次停运',symbol:'停',role:'MERCHANT',permission:'merchant.dispatch'},
  {key:'corrections-review',title:'乘客资料纠错',subtitle:'线上核验与更正记录',symbol:'正',role:'ADMIN',permission:'admin.support'},
  {key:'corrections-finance',title:'纠错退差价',subtitle:'原交易退差价与结果核对',symbol:'差',role:'ADMIN',permission:'admin.refunds.execute'},
  {key:'corrections-own',title:'我的资料纠错',subtitle:'订单乘客资料更正申请',symbol:'正',role:'USER',permission:'own.support'},
  {key:'bus-care-support',title:'运行异常售后',subtitle:'协商方案与逐票余款',symbol:'协',role:'ADMIN',permission:'admin.support'},
  {key:'bus-care-finance',title:'异常售后退款',subtitle:'本人确认后的原路退还',symbol:'款',role:'ADMIN',permission:'admin.refunds.execute'},
  {key:'bus-care-own',title:'我的异常售后',subtitle:'确认协商方案与查询退款',symbol:'协',role:'USER',permission:'own.support'},
  {key:'refunds-review',title:'退票审核',subtitle:'退票申请与陪同资格核对',symbol:'退',role:'ADMIN',permission:'admin.refunds.review'},
  {key:'refunds-execute',title:'退款执行',subtitle:'原交易退款与结果恢复',symbol:'款',role:'ADMIN',permission:'admin.refunds.execute'},
  {key:'refunds-own',title:'我的退票退款',subtitle:'本人申请与退款进度',symbol:'退',role:'USER',permission:'own.support'},
  { key: 'checkin-manage', title: '班次核销授权', subtitle: '授权、撤销与核销记录', symbol: '权', role: 'ADMIN', permission: 'admin.checkin.manage' },
  { key: 'checkin-driver', title: '乘车核销', subtitle: '仅限管理员授权班次', symbol: '验', role: 'DRIVER', permission: 'driver.tasks' },
  { key: 'checkin-station', title: '站点核销', subtitle: '仅限管理员授权班次与站点', symbol: '验', role: 'ADMIN', permission: 'station.checkin' },
  { key: 'checkin-merchant', title: '站点核销', subtitle: '所属承运班次专项授权', symbol: '验', role: 'MERCHANT', permission: 'station.checkin' },
  { key: 'journeys', title: '我的订单', subtitle: '直通车票与出行记录', symbol: '票', role: 'USER', permission: 'own.orders' },
  { key: 'travellers', title: '常用资料', subtitle: '常用乘车人', symbol: '人', role: 'USER', permission: 'own.profile' },
  { key: 'support', title: '售后服务', subtitle: '咨询与退款进度', symbol: '助', role: 'USER', permission: 'own.support' },
  { key: 'merchant-dispatch', title: '承运安排', subtitle: '所属班次与待确认调度', symbol: '程', role: 'MERCHANT', permission: 'merchant.dispatch' },
  { key: 'vehicles', title: '车辆资源', subtitle: '车辆状态与可用时间', symbol: '车', role: 'MERCHANT', permission: 'merchant.vehicles' },
  { key: 'statements', title: '结算账单', subtitle: '查看所属商家账单', symbol: '账', role: 'MERCHANT', permission: 'merchant.statements' },
  { key: 'merchants', title: '商家审核', subtitle: '入驻资料与审核状态', symbol: '审', role: 'ADMIN', permission: 'admin.merchants' },
  { key: 'catalog', title: '线路与班次', subtitle: '站点、线路及查询班次维护', symbol: '线', role: 'ADMIN', permission: 'admin.catalog' },
  { key: 'dispatch', title: '调度中心', subtitle: '班次、车辆与司机安排', symbol: '调', role: 'ADMIN', permission: 'admin.dispatch' },
  { key: 'aftercare', title: '客服售后', subtitle: '咨询、异常与售后待办', symbol: '服', role: 'ADMIN', permission: 'admin.support' },
  { key: 'finance', title: '财务对账', subtitle: '收退款与结算记录', symbol: '财', role: 'ADMIN', permission: 'admin.finance' },
  { key: 'tasks', title: '我的任务', subtitle: '本人行程与执行进度', symbol: '程', role: 'DRIVER', permission: 'driver.tasks' },
  { key: 'exceptions', title: '异常记录', subtitle: '延误、故障与处理进度', symbol: '报', role: 'DRIVER', permission: 'driver.tasks' },
] as const;
export const basePermissions: Record<Role, string[]> = {
  USER: ['own.orders', 'own.profile', 'own.support'],
  MERCHANT: ['merchant.orders', 'merchant.vehicles', 'merchant.products', 'merchant.statements', 'merchant.dispatch'],
  ADMIN: ['admin.merchants', 'admin.dispatch', 'admin.support', 'admin.catalog'],
  DRIVER: ['driver.tasks'],
};
export function canUse(p: Principal, m: typeof modules[number]) {
  return p.identity.enabled && p.role === m.role && p.identity.roles.includes(p.role)
    && p.identity.permissions.includes(m.permission)
    && (p.role !== 'MERCHANT' || (!!p.identity.merchantId && p.identity.merchantApproved === true))
    && (p.role !== 'DRIVER' || !!p.identity.driverId);
}
