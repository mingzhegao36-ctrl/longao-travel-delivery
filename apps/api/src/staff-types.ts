import type { Role } from './access.js';

export interface StaffGrant {
  role: Exclude<Role, 'USER'>;
  permission: string;
  scope: { kind: 'PLATFORM' | 'MERCHANT' | 'TRIP' | 'STATION' | 'SELF'; id: string };
}
export interface StaffContext {
  source: 'WECHAT' | 'WEB_STAFF';
  environment: string;
  appid: string;
  staffId: string;
  canonicalActorId: string;
  authVersion: number;
  permissionsVersion: number;
  grants: StaffGrant[];
}
export interface StaffResource {
  tripId?: string;
  merchantId?: string;
  stationId?: string;
  staffId?: string;
}
export interface StaffRecord {
  staff_id: string;
  display_name: string;
  status: 'INVITED' | 'ACTIVE' | 'DISABLED';
  management_mode: 'STAFF_MANAGED';
  auth_version: number;
  permissions_version: number;
  person_verified_at_ms: number | null;
}
