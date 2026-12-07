import type {Trip} from './catalog.service.js';
import type {ChangePlan} from './catalog-adjustment.js';
import {factHash} from './trip-change-links.js';
export function tripExecutionScope(plan:ChangePlan,trip:Trip|undefined){
 const p=plan.preview.proposal;
 if(!trip||p.routeId!==trip.routeId||p.enabled!==trip.enabled)return;
 if(factHash(p.stopTimes)===factHash(trip.stopTimes))return 'CAPACITY' as const;
 // Provisional: delays within the same local calendar day do not change age or fare.
 // Earlier departures, cross-day changes and different stops use a new booking.
 if(!trip.stopTimes||p.stopTimes.length!==trip.stopTimes.length)return;
 if(p.stopTimes.every((s,i)=>{const b=trip.stopTimes![i];return s.stationId===b.stationId&&(['arrivalAt','departureAt'] as const).every(k=>s[k].slice(0,10)===b[k].slice(0,10)&&Number.isFinite(Date.parse(s[k]))&&Date.parse(s[k])>=Date.parse(b[k]));}))return 'SAME_DAY_DELAY' as const;
}
