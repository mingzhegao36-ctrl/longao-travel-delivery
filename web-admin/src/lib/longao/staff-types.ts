export type StaffStatus = 'INVITED' | 'ACTIVE' | 'DISABLED';
export type ScopeKind = 'PLATFORM' | 'MERCHANT' | 'TRIP' | 'STATION' | 'SELF';

export interface Grant {
  role: 'ADMIN' | 'MERCHANT' | 'DRIVER';
  permission: string;
  scope: { kind: ScopeKind; id: string };
}

export interface Staff {
  staffId: string;
  employeeCode: string;
  displayName: string;
  username: string;
  status: StaffStatus;
  authVersion: number;
  permissionsVersion: number;
  grants: Grant[];
  // 仅用于本地样例的激活状态，不作为正式接口请求字段。
  activationComplete?: boolean;
}

export interface CreateStaff {
  employeeCode: string;
  displayName: string;
  username: string;
  reason: string;
}

export interface PermissionUpdate {
  expectedPermissionsVersion: number;
  grants: Grant[];
  reason: string;
}

export interface AuditItem {
  id: number;
  at: string;
  action: string;
  target: string;
  reason: string;
}

export interface StaffDirectory {
  actorId: string;
  staff: Staff[];
}

export interface PreviewState extends StaffDirectory {
  audit: AuditItem[];
  sequence: number;
}

export interface PermissionOption {
  code: string;
  name: string;
  group: string;
  description: string;
}
