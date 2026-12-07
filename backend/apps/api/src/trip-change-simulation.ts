import {ConflictException,ForbiddenException} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {scope,note,requestInput,replay,type Workflow} from './trip-change-workflow.js';
import {preflight,type ReadinessContext} from './trip-change-readiness.js';
import {factHash,type LinkFacts} from './trip-change-links.js';
import type {Principal} from './access.js';
export interface SimulationContext extends ReadinessContext {links:LinkFacts}
type Issue={key:string;label:string};
const labels={orders:'客运订单',reservations:'分段预留',tickets:'逐人票券',checkins:'核销',releases:'放座',refunds:'退票申请',corrections:'票券纠错',restrictions:'票券限制',dispatch:'调度',freight:'跟班货运'};
const active=(s:string)=>['HELD','SOLD'].includes(s);
const interval=(ids:string[],from:string,to:string)=>{const a=ids.indexOf(from),b=ids.indexOf(to);return a<0||b<=a?null:ids.slice(a,b).map((id,i)=>({fromId:id,toId:ids[a+i+1]}));};
export function simulate(w:Workflow,c:SimulationContext){
 const f=c.links,issues:Issue[]=[],add=(key:string,label:string)=>issues.push({key,label});
 const source=w.plan.preview.before.route.stationIds,target=c.routes.find(r=>r.id===w.plan.preview.proposal.routeId),proposal=w.plan.preview.proposal;
 const coverage=Object.entries(labels).map(([key,label])=>{const rows=f[key as keyof typeof labels];if(rows===null)add('unknown:'+key,label+'尚未接入，不能按空记录核对');return {key,label,count:rows?.length??null,known:rows!==null};});
 const orders=new Map(f.orders.map(r=>[r.id,r.body])),tickets=new Map((f.tickets||[]).map(r=>[r.id,r]));
 const orderRows=f.orders.map(({id,body:o})=>{
  const rs=f.reservations.filter(r=>r.order_id===id),ts=(f.tickets||[]).filter(r=>r.order_id===id),releases=(f.releases||[]).filter(r=>r.order_id===id);
  const count=o.passengers?.length,from=o.selection?.from?.id,to=o.selection?.to?.id,expected=interval(source,from,to),mapped=target?interval(target.stationIds,from,to):null;
  const occupied=active(o.inventoryStatus),effective=Number.isSafeInteger(count)?count-releases.length:null;
  if(o.id!==id||o.selection?.tripId!==w.tripId||!Number.isSafeInteger(count)||count<1||(o.passengers||[]).some((p:any)=>!p.id)||new Set((o.passengers||[]).map((p:any)=>p.id)).size!==count)add('order:'+id,'订单 '+id+' 的标识、班次或乘客快照不一致');
  if(!expected||rs.length!==expected.length||rs.some(r=>r.trip_id!==w.tripId||r.state!==o.inventoryStatus||r.seats!==count||!expected.some(s=>s.fromId===r.from_id&&s.toId===r.to_id)))add('reservation:'+id,'订单 '+id+' 的分段预留与原单不一致');
  if(effective===null||effective<0)add('release-count:'+id,'订单 '+id+' 放座数量异常');
  if(occupied&&['CANCELLED','EXPIRED'].includes(o.status))add('order-state:'+id,'已关闭订单仍占座，须核对关单及释放');
  if(o.inventoryStatus==='HELD'&&(!Number.isFinite(Date.parse(o.reservation?.paymentDeadline))||Date.parse(o.reservation.paymentDeadline)<=Date.now()))add('held:'+id,'订单 '+id+' 预留到期但未释放，试算仍保留占座');
  if(f.tickets!==null&&((o.inventoryStatus==='SOLD'&&ts.length!==count)||(o.inventoryStatus==='HELD'&&ts.length)))add('ticket-count:'+id,'订单 '+id+' 票券数量与库存状态不符');
  if(occupied&&!mapped)add('mapping:'+id,'订单 '+id+' 的原乘车区间在拟方案中不存在');
  const departure=proposal.stopTimes.find(s=>s.stationId===from)?.departureAt??null;
  return {id,orderNo:o.orderNo,status:o.status,inventoryStatus:o.inventoryStatus,fromId:from,toId:to,passengers:count,tickets:f.tickets===null?null:ts.length,released:f.releases===null?null:releases.length,effectiveSeats:f.releases===null?null:effective,occupied,beforeDeparture:o.selection?.departureAt,afterDeparture:departure,paymentDeadline:o.reservation?.paymentDeadline??null,targetSegments:mapped,action:occupied?'保留原区间试算；原价、付款截止及原单快照保持，迁移待执行协议':'保留历史，不迁移'};
 });
 for(const r of f.reservations)if(!orders.has(r.order_id))add('orphan-reservation:'+r.order_id,'班次有孤立占座记录，不能排除');
 const ticketRows=(f.tickets||[]).map(t=>{const o=orders.get(t.order_id),b=t.body;
  if(!o||b.id!==t.id||b.orderId!==t.order_id||b.passengerId!==t.passenger_id||b.tripId!==w.tripId||b.fromId!==o.selection?.from?.id||b.toId!==o.selection?.to?.id||!o.passengers?.some((p:any)=>p.id===t.passenger_id))add('ticket:'+t.id,'票券 '+t.id+' 与原订单/乘客/区间不一致');
  return {id:t.id,orderId:t.order_id,checked:(f.checkins||[]).some(x=>x.ticket_id===t.id),released:(f.releases||[]).some(x=>x.ticket_id===t.id),restriction:(f.restrictions||[]).find(x=>x.ticket_id===t.id)?.kind??null};});
 const relations:{kind:string;id:string;orderId:string|null;ticketId:string|null;state:string}[]=[];
 for(const kind of ['refunds','corrections','releases','checkins','restrictions'] as const)for(const r of f[kind]||[]){
  const t=r.ticket_id?tickets.get(r.ticket_id):null,b=r.body;
  const refs=kind==='refunds'?(b?.lines||[]).map((x:any)=>x.ticketId):r.ticket_id?[r.ticket_id]:[];
  if((r.order_id&&!orders.has(r.order_id))||refs.some((id:string)=>!tickets.has(id)||(r.order_id&&tickets.get(id)?.order_id!==r.order_id))||(kind==='checkins'&&(r.trip_id!==w.tripId||b?.ticketId!==r.ticket_id||b?.tripId!==r.trip_id||b?.stationId!==t?.body.fromId))||(b?.orderId&&b.orderId!==r.order_id)||(kind==='corrections'&&b?.ticketId!==r.ticket_id))add(kind+':'+(r.id||r.ticket_id),'售后/核销记录与订单或票券关联不一致');
  if(kind==='releases'){const refund=(f.refunds||[]).find(x=>x.id===r.refund_id);if(!refund||refund.order_id!==r.order_id||refund.body.state!=='SUCCEEDED'||!refund.body.lines?.some((x:any)=>x.ticketId===r.ticket_id))add('release-proof:'+r.ticket_id,'放座记录缺少本单成功退款依据，需核对停运或售后专项');}
  if(kind==='restrictions'&&r.kind!=='REFUNDED')add('restriction:'+r.ticket_id,'票券 '+r.ticket_id+' 存在有效售后限制');
  relations.push({kind:labels[kind],id:r.id||r.ticket_id,orderId:r.order_id||t?.order_id||null,ticketId:r.ticket_id||null,state:b?.state||r.kind||(kind==='releases'?'已登记放座':'已核销')});
 }
 for(const kind of ['dispatch','freight'] as const)for(const r of f[kind]||[])relations.push({kind:labels[kind],id:r.id||r.trip_id,orderId:null,ticketId:null,state:r.body.status||'未知'});
 const resourceTrial=(f.dispatch||[]).map(r=>{
  const b=r.body,start=proposal.stopTimes[0]?.departureAt,end=proposal.stopTimes.at(-1)?.arrivalAt,conflicts:string[]=[];
  const overlap=(a:string,z:string)=>Date.parse(a)<=Date.parse(end||'')&&Date.parse(z)>=Date.parse(start||'');
  if(b.tripId!==w.tripId||b.status!=='PLANNED')conflicts.push('原调度关联或状态不适用');
  if(!start||!end||!Number.isFinite(Date.parse(start))||!Number.isFinite(Date.parse(end)))conflicts.push('目标资源时间窗不完整');
  for(const [kind,id]of [['vehicles',b.vehicle?.id],['drivers',b.driver?.id]]){const live=f.resources?.items.find(x=>x.kind===kind&&x.id===id)?.body;
   if(!live||!live.enabled||live.merchantId!==b.merchantId)conflicts.push((kind==='vehicles'?'车辆':'司机')+'当前不可用或归属变化');
   else{if(kind==='vehicles'&&(!Number.isSafeInteger(live.seats)||live.seats<proposal.capacity))conflicts.push('车辆座位数不足拟容量');if(live.unavailable?.some((x:any)=>overlap(x.startAt,x.endAt)))conflicts.push('资源不可用时段与拟时刻重叠');}
  }
  if(!f.resources||f.resources.commerce===null)conflicts.push('跨业务车辆/司机预留尚未接入');
  const competing=[...(f.resources?.plans||[]),...(f.resources?.commerce||[]).filter(x=>x.state!=='RELEASED')];
  if(competing.some(x=>(x.vehicle_id===b.vehicle?.id||x.driver_id===b.driver?.id)&&(overlap(x.start_at,x.end_at)||(x.state==='ACTIVE'&&Date.parse(x.end_at)<=Date.now()))))conflicts.push('车辆或司机与其他客货任务时段冲突，含超时未归还');
  for(const [i,label]of conflicts.entries())add('resource:'+r.trip_id+':'+i,label);
  return {tripId:r.trip_id,beforeStart:b.startAt,beforeEnd:b.endAt,afterStart:start,afterEnd:end,conflicts,notice:'沿用当前车辆和司机试算，不预留资源、不重新派单；岗位及承运资格另核'};
 });
 // Project from original order intervals; never silently drop unmatched orders or expired HELD seats.
 const projectionKnown=!!target&&f.releases!==null&&orderRows.every(o=>!o.occupied||o.targetSegments&&o.effectiveSeats!==null&&o.effectiveSeats>=0);
 const segments=target?.stationIds.slice(0,-1).map((fromId,i)=>{const toId=target.stationIds[i+1],before=c.impact?.segments?.find(s=>s.fromId===fromId&&s.toId===toId)?.occupied??null;
  const projected=projectionKnown?orderRows.filter(o=>o.occupied&&o.targetSegments?.some(s=>s.fromId===fromId&&s.toId===toId)).reduce((n,o)=>n+o.effectiveSeats!,0):null;
  return {fromId,toId,fromName:c.stations.find(s=>s.id===fromId)?.name||fromId,toName:c.stations.find(s=>s.id===toId)?.name||toId,before,projected,capacity:proposal.capacity,shortfall:projected===null?null:Math.max(0,projected-proposal.capacity)};
 })??[];
 if(segments.some(s=>s.shortfall!==null&&s.shortfall>0))add('projected-capacity','拟方案分段容量不足');
 const check=preflight(w,c),blockers=[...check.blockers,...issues];
 const token=factHash({algorithm:1,preflight:check.token,facts:factHash(f),issues,segments,orderRows});
 return {token,capturedAt:new Date().toISOString(),mode:f.mode,coverage,orders:orderRows,tickets:ticketRows,relations,resourceTrial,issues,segments,blockers,outcome:blockers.length?'BLOCKED' as const:'SIMULATED' as const,executionEnabled:false as const,moneyCalculated:false as const,
  steps:['执行前重新核对班次、关联版本、乘客意向和独立复核','按原乘车区间计算目标分段容量，未知或不一致必须先处理','原订单、票价、付款截止和售后历史保留；迁移需另行实现原子写入与回滚协议','逐票、调度及货运执行接口未接通；本次只保存试算，不改票、不放座、不发送通知'],
  notice:'试算按当前事实生成，不锁座，也不是执行许可。差价、退款和客货重排未执行；存在异常时分段数字仅供排查。'};
}
export type SimulationReport={id:string;actor:string;at:string;note:string;workflowVersion:number;snapshot:ReturnType<typeof simulate>};
export function simulationView(w:Workflow,p:Principal,c:SimulationContext){const s=scope(p);if(s.user)throw new ForbiddenException('业务关联核对仅限业务人员');const current=simulate(w,c);return {current,reports:(w.simulationReports||[]).slice(-20).reverse().map(r=>({...r,stale:r.snapshot.token!==current.token})),canRecord:(s.submit||s.review)&&w.status==='COLLECTING'};}
export function recordSimulation(w:Workflow,p:Principal,input:unknown,c:SimulationContext){const s=scope(p);if(!(s.submit||s.review))throw new ForbiddenException('仅运营或调度可保存试算');const d=requestInput(input),prior=replay(w,p,d,'SIMULATION_RECORD');if(prior.old)return w;
 if(w.status!=='COLLECTING'||d.version!==w.version)throw new ConflictException('流程状态或版本已变化，请刷新');const message=note(d.note),snapshot=simulate(w,c);if(d.token!==snapshot.token)throw new ConflictException('业务关联或试算已变化，请重新计算');
 const at=new Date().toISOString();(w.simulationReports??=[]).push({id:randomUUID(),actor:p.identity.id,at,note:message,workflowVersion:w.version+1,snapshot});w.version++;w.events.push({actor:p.identity.id,action:'SIMULATION_RECORD',at,note:message});w.requests.push(prior.entry);return w;
}
