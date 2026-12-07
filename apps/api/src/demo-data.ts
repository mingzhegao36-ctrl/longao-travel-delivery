import { basePermissions, type Identity, type Role } from './access.js';
function account(id: string, name: string, role: Role, extra: Partial<Identity> = {}): Identity {
  return { id, name, roles: [role], permissions: [...basePermissions[role]], enabled: true, ...extra };
}
export function demoIdentities(): Identity[] {
  return [
    account('demo-user', '体验用户', 'USER'),
    account('demo-dispatch-reviewer', '调度审核员 · 演示', 'ADMIN', { permissions: ['admin.dispatch'] }),
    account('demo-merchant', '雪原出行 · 演示商家', 'MERCHANT', { merchantId: 'merchant-a', merchantApproved: true }),
    account('demo-admin', '运营管理员', 'ADMIN', { permissions: [...basePermissions.ADMIN, 'admin.checkin.manage','admin.refunds.review'] }),
    account('demo-driver', '司机小林 · 演示', 'DRIVER', { driverId: 'driver-a' }),
    account('demo-finance', '财务管理员', 'ADMIN', { permissions: ['admin.finance','admin.refunds.execute'] }),
    account('demo-pending', '待审核商家', 'MERCHANT', { merchantId: 'merchant-pending', merchantApproved: false }),
    account('demo-merchant-b', '远行车队 · 演示商家', 'MERCHANT', { merchantId: 'merchant-b', merchantApproved: true }),
    account('demo-driver-b', '司机小周 · 演示', 'DRIVER', { driverId: 'driver-b' }),
    account('demo-station', '站点工作人员 · 演示', 'ADMIN', { permissions: ['station.checkin'] }),
    account('demo-station-merchant', '商家站点人员 · 演示', 'MERCHANT', { permissions: ['station.checkin'], merchantId:'merchant-a',merchantApproved:true }),
  ];
}
export interface WorkRecord {
  id: string; module: string; title: string; subtitle: string; status: string;
  ownerId?: string; merchantId?: string; driverId?: string; details: { label: string; value: string }[];
}
export const records: WorkRecord[] = [
  { id: 'order-a', module: 'journeys', ownerId: 'demo-user', title: '哈尔滨 → 雪乡', subtitle: '直通车 · 体验订单', status: '待出行', details: [{ label: '乘车站点', value: '哈尔滨示例站' }, { label: '说明', value: '模拟订单，没有实际预订或付款' }] },
  { id: 'order-other', module: 'journeys', ownerId: 'someone-else', title: '其他用户订单', subtitle: '不可访问样例', status: '待出行', details: [] },
  { id: 'vehicle-a', module: 'vehicles', merchantId: 'merchant-a', title: '7 座商务车', subtitle: '示例车辆 A01', status: '可安排', details: [{ label: '所属', value: '雪原出行 · 演示商家' }] },
  { id: 'merchant-review', module: 'merchants', title: '示例商家入驻申请', subtitle: '资料待核对', status: '待审核', details: [{ label: '说明', value: '演示申请，不包含真实商家资料' }] },
  { id: 'dispatch-a', module: 'dispatch', title: '哈尔滨 → 雪乡', subtitle: '直通车 · 示例班次', status: '待安排', details: [{ label: '资源', value: '车辆及司机待确认' }] },
  { id: 'aftercare-a', module: 'aftercare', title: '出行时间咨询', subtitle: '示例工单', status: '待回复', details: [{ label: '咨询内容', value: '希望了解示例班次出发时间' }] },
  { id: 'task-a', module: 'tasks', driverId: 'driver-a', title: '哈尔滨 → 雪乡', subtitle: '今日任务 · 商务车 A01', status: '待出发', details: [{ label: '集合', value: '08:30 · 示例集合点' }, { label: '行程', value: '哈尔滨 → 亚布力 → 雪乡' }, { label: '车辆', value: '7 座商务车 A01（示例）' }] },
  { id: 'task-b', module: 'tasks', driverId: 'driver-b', title: '亚布力 → 哈尔滨', subtitle: '另一司机任务', status: '待出发', details: [] },
];
