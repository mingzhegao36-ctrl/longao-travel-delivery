import type {DatabaseSync} from 'node:sqlite';
import type {LinkFacts} from './trip-change-links.js';
import type {Trip} from './catalog.service.js';
import {factHash} from './trip-change-links.js';
export function resourcePreservation(db:DatabaseSync,facts:LinkFacts,trip:Trip,capacity:number,delay:boolean){
 const blockers:{key:string;label:string}[]=[],add=(key:string,label:string)=>blockers.push({key:'resources:'+key,label});
 const requests:any[]=[],plans=db.prepare('SELECT * FROM dispatch_plans WHERE trip_id=?').all(trip.id);
 const optional=(table:string,sql:string)=>db.prepare("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'").get(table)?db.prepare(sql).all(trip.id):[];
 const fulfillment=optional('fulfillment_records','SELECT * FROM fulfillment_records WHERE trip_id=?');
 const merchants:any[]=[];
 if(facts.checkins===null||facts.dispatch===null)add('unknown','核销或调度依据尚未接入');
 if(delay&&((facts.checkins||[]).length||plans.length))add('delay','已核销或已派车班次的调时须先协调，当前同日延后不直接覆盖');
 for(const row of facts.checkins||[]){const t=(facts.tickets||[]).find(t=>t.id===row.ticket_id),b=row.body;
  const rs=db.prepare('SELECT * FROM checkin_requests WHERE trip_id=? AND json_extract(body,\'$.ticketId\')=? ORDER BY request_key').all(trip.id,row.ticket_id);requests.push(...rs);
  if(!t||row.trip_id!==trip.id||b?.ticketId!==row.ticket_id||b?.tripId!==trip.id||b?.stationId!==t.body.fromId||b?.mode!=='LOCAL_SIMULATION'||!Number.isFinite(Date.parse(b?.checkedAt))||!Number.isSafeInteger(b?.grantVersion)||b.grantVersion<1||!Number.isSafeInteger(b?.planVersion)||b.planVersion<1||!rs.some(r=>r.actor_id===b.actorId&&r.role===b.role&&factHash(JSON.parse(String(r.body)))===factHash(b))||(facts.releases||[]).some(r=>r.ticket_id===row.ticket_id)||(facts.restrictions||[]).some(r=>r.ticket_id===row.ticket_id))add('checkin:'+row.ticket_id,'核销记录与票券、原核销回执或售后状态不一致');
 }
 for(const row of plans){const b=JSON.parse(String(row.body)),vehicle=facts.resources?.items.find(r=>r.kind==='vehicles'&&r.id===b.vehicle?.id)?.body,driver=facts.resources?.items.find(r=>r.kind==='drivers'&&r.id===b.driver?.id)?.body;
  const m=db.prepare("SELECT 1 FROM sqlite_master WHERE name='ops_merchants'").get()?db.prepare('SELECT * FROM ops_merchants WHERE id=?').get(b.merchantId):null;if(m)merchants.push(m);
  if(row.trip_id!==b.tripId||b.tripId!==trip.id||b.status!=='PLANNED'||row.vehicle_id!==b.vehicle?.id||row.driver_id!==b.driver?.id||row.merchant_id!==b.merchantId||row.start_at!==b.startAt||row.end_at!==b.endAt||!Number.isSafeInteger(b.version)||b.version<1||!vehicle?.enabled||!driver?.enabled||vehicle.merchantId!==b.merchantId||driver.merchantId!==b.merchantId||!Number.isSafeInteger(vehicle.seats)||capacity>vehicle.seats||!Number.isFinite(Date.parse(b.startAt))||!Number.isFinite(Date.parse(b.endAt))||Date.parse(b.startAt)>Date.parse(trip.departureAt)||Date.parse(b.endAt)<Date.parse(trip.stopTimes?.at(-1)?.arrivalAt||'')||(m&&JSON.parse(String(m.body)).state!=='APPROVED'))add('dispatch:'+trip.id,'当前派单、资源归属、可用状态或车辆座位数不支持容量调整');
 }
 for(const r of fulfillment){const b=JSON.parse(String(r.body));if(['IN_SERVICE','COMPLETION_REPORTED','COMPLETED'].includes(b.state))add('started','班次已进入履约，不能套用发车前容量调整');}
 return {blockers,proof:{requests,plans,fulfillment,merchants}};
}
