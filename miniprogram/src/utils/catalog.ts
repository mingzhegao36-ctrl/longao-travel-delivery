export interface Station {
  latitude?: number; longitude?: number; id: string; name: string; address: string; guidance: string; enabled: boolean; version: number }
export interface Route { id: string; name: string; stationIds: string[]; intervalFares?: {fromId:string;toId:string;fareFen:number}[]; enabled: boolean; version: number; available: boolean }
export interface Trip { id: string; routeId: string; departureAt: string; cutoffAt: string; fareFen: number; stopTimes?: {stationId:string;arrivalAt:string;departureAt:string}[]; capacity: number; enabled: boolean; version: number; segments?: {fromId:string;toId:string;capacity:number;occupied:number;remaining:number}[] }
export interface Catalog { dataMode?: string; bookingEnabled?: boolean; stations: Station[]; routes: Route[]; trips: Trip[] }
export interface TripImpact {
  trip:{id:string;version:number;routeName:string;departureAt:string;capacity:number;enabled:boolean};
  capturedAt:string;dataMode:string;occupancyFloor:number|null;notice:string;
  checks:{key:string;label:string;count:number|null;detail:string}[];
  segments:({fromId:string;toId:string;fromName:string;toName:string;capacity:number;occupied:number;remaining:number}[])|null;
}
export interface PublicRoute {
  historicalDirections?: string[][];
  bookingAccess?: 'PUBLIC' | 'TEST_ONLY' | 'CLOSED';
  bookingEnabled?: boolean;
  id: string;
  name: string;
  stations: Station[];
  intervalFares?: { fromId: string; toId: string; fareFen: number }[];
  nextDate: string;
  tripCount: number;
}
export interface RouteList {
  dataMode?: string;
  paymentEnabled?: boolean;
  bookingEnabled?: boolean;
  routes: PublicRoute[];
  today: string;
  endDate?: string;
}
export function chinaDate(offset = 0) { return new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10); }
export function price(fen: number) { return (fen / 100).toFixed(2); }

export function canBookRoute(
  local: boolean,
  dataMode: string | undefined,
  enabled: boolean | undefined,
  route: { bookingAccess?: PublicRoute['bookingAccess']; bookingEnabled?: boolean },
): boolean {
  if (enabled === false || route.bookingEnabled === false || route.bookingAccess === 'CLOSED') return false;
  if (local) return dataMode === 'local-persisted-demo' || enabled === true;
  return enabled === true && route.bookingAccess === 'PUBLIC';
}

export function bookingNotice(dataMode: string | undefined, bookingEnabled: boolean, paymentEnabled?: boolean): string {
  if (dataMode === 'local-persisted-demo') return '';
  if (!bookingEnabled) return '暂未开放购票';
  if (paymentEnabled === true) return '';
  if (paymentEnabled === false) return '暂未开放支付';
  return '支付状态待确认';
}
