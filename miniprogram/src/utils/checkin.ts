import { chinaTime } from './bus-orders';
export interface Grant {
  userId: string;
  role: string;
  name: string;
  version: number;
  enabled: boolean;
  effective: boolean;
  stationIds: string[];
  stationNames: string[];
}
export interface CheckinTrip {
  id: string;
  routeName: string;
  planVersion: number;
  tripVersion?: number;
  catalogToken?: string;
  planReady?: boolean;
  planIssue?: string;
  canPlan?: boolean;
  driverId?: string;
  merchantId?: string;
  stops: {
    stationId: string;
    name: string;
    departureAt: string;
  }[];
  canCheckIn: boolean;
  grants: Grant[];
}
export interface Board {
  actorId: string;
  manage: boolean;
  role: string;
  dataMode?: string;
  scopeNote?: string;
  trips: CheckinTrip[];
  people: {
    id: string;
    name: string;
    role: string;
  }[];
  drivers?: {
    driverId: string;
    merchantId: string;
    label: string;
  }[];
}
export interface Preview {
  ticketId: string;
  nameMasked: string;
  ticketType: string;
  fromName: string;
  toName: string;
  departureAt: string;
  grantVersion: number;
  planVersion: number;
}
export interface Receipt {
  ticketId: string;
  stationId: string;
  actorId: string;
  checkedAt: string;
  mode: string;
}
export interface Pending {
  tripId: string;
  requestKey: string;
}
export interface CheckinEvent {
  actor_id: string;
  kind?: string;
  after_json: string;
  created_at: string;
}
export function storage(id: string, mode = 'local-persisted-demo') {
  const namespace = mode === 'mysql-checkin' ? 'cloud' : 'local';
  return `longao.checkin.pending.${namespace}.v1:${id}`;
}
export function eventView(e: CheckinEvent, board: Board | null) {
  const value: unknown = JSON.parse(e.after_json);
  const g = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const isPlan = e.kind === 'PLAN' || (!g.userId && typeof g.driverId === 'string');
  const target = isPlan ? `司机 ${String(g.driverId || '')}`
    : board?.people.find(p => p.id === g.userId)?.name || String(g.userId || '');
  return {
    actor: e.actor_id, target, reason: typeof g.reason === 'string' ? g.reason : '',
    action: isPlan ? '核销司机安排' : g.enabled === true ? '授权/更新' : '撤销',
    at: chinaTime(e.created_at),
  };
}

export const clearedCheckinNotice = { alreadyCheckedIn: false, alreadyCheckedNote: '' };

export function checkinData(local: boolean) {
  return {
    ...clearedCheckinNotice,
    local: local, loading: false, busy: false, error: '', needsLogin: false,
    board: null as Board | null, trip: null as CheckinTrip | null,
    tripIndex: 0, personIndex: 0, stationIndex: 0, driverIndex: 0,
    tripLabels: [] as string[],
    stationChoices: [] as {
      id: string;
      name: string;
      checked: boolean;
    }[],
    reason: '', planReason: '', planUncertain: false, inputCode: '',
    preview: null as Preview | null, receipt: null as Receipt | null,
    history: [] as Receipt[], events: [] as ReturnType<typeof eventView>[],
    eventCount: 0, pending: null as Pending | null,
  };
}
