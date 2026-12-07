import type { Principal } from './access.js';
import { fail } from './admin-http.js';
import { grantMatches } from './staff-permissions.js';

export const refundReads = ['admin.refunds.read', 'admin.refunds.apply',
  'admin.refunds.review', 'admin.refunds.execute'];

export function allowed(p: Principal, codes: string[], tripId?: string) {
  return !!p.staff && p.role === 'ADMIN' && p.staff.grants.some(grant =>
    codes.some(code => grantMatches(grant, 'ADMIN', code, { tripId })));
}

// Only platform and exact trip scopes cover bus records. A station grant does
// not silently become permission to read every passenger on a whole trip.
export function scopeSql(p: Principal, codes: string[], params: unknown[], column = 'o.trip_id') {
  if (allowed(p, codes)) return '1=1';
  const ids = [...new Set(p.staff?.grants.filter(g => g.role === 'ADMIN'
    && codes.includes(g.permission) && g.scope.kind === 'TRIP').map(g => g.scope.id) || [])];
  if (!ids.length) fail(403, 'PERMISSION_DENIED');
  const markers = ids.map(id => {
    params.push(id);
    return '$' + params.length;
  });
  return `${column} IN (${markers.join(',')})`;
}

export function requireBusiness(p: Principal, codes: string[], tripId?: string) {
  if (!allowed(p, codes, tripId)) fail(403, 'PERMISSION_DENIED');
}

export const maskName = (name: string) => Array.from(name)[0] + '**';
