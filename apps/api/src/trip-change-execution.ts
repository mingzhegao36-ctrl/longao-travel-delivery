import { cutoffBeforeDeparture } from './ticket-sale-settings.js';
import {tripExecutionScope} from './trip-execution-scope.js';
import {ticketNotice} from './ticket-notices.js';
import {BadRequestException,ConflictException,ForbiddenException} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from './access.js';
import type {Trip} from './catalog.service.js';
import {factHash} from './trip-change-links.js';
import {drillGate} from './trip-change-drill.js';
import type {SimulationContext} from './trip-change-simulation.js';
import {note,replay,requestInput,scope,type Workflow} from './trip-change-workflow.js';
import {requireRunningTrip} from './trip-suspension.js';

export interface ExecutionReceipt {
 id:string;mode:'LOCAL_CAPACITY'|'LOCAL_SAME_DAY_DELAY';state:'COMMITTED';actor:string;at:string;note:string;
 sourceToken:string;simulationReportId:string;preflightReportId:string;
 before:Trip;after:Trip;preservedLinksHash:string;segments:{fromId:string;toId:string;occupied:number;capacity:number;remaining:number}[];
 hash:string;preservedInvariantHash?:string;orderChanges?:{orderId:string;before:Record<string,unknown>;after:Record<string,unknown>}[];preservedTicketFactsHash?:string;preservedTickets?:number;preservedClosedRefunds?:number;preservedSuccessfulRefunds?:number;preservedReleasedTickets?:number;
}
const receiptHash=(r:Omit<ExecutionReceipt,'hash'>)=>factHash(r);
const linkLabels={tickets:'票券',checkins:'核销',releases:'放座',refunds:'退票',corrections:'纠错',restrictions:'票券限制',dispatch:'调度',freight:'跟班货运'};
function intact(r:ExecutionReceipt){const {hash,...body}=r;return hash===receiptHash(body);}
export function executionGate(w:Workflow,c:SimulationContext&{suspended?:boolean}){
 const g=drillGate(w,c),blockers=[...g.blockers],proposal=w.plan.preview.proposal,trip=c.trip;
 const add=(key:string,label:string)=>blockers.push({key,label}),executionScope=tripExecutionScope(w.plan,trip);
 if(executionScope==='SAME_DAY_DELAY'&&(Date.parse(trip!.departureAt)<=Date.now()||(c.links.checkins||[]).length||(c.links.dispatch||[]).length))add('delay-started','同日延后须在原始发前且未核销、未派车；已派车请先核对并调整资源安排');
 if(c.suspended)add('suspended','班次已停运，不能执行容量调整');
 if(!executionScope)add('capacity-only','当前执行支持容量和同日延后；提前、跨日、换线改站请另建班次并办理改签，停运走专门流程');
 if(!Number.isSafeInteger(proposal.capacity)||proposal.capacity<1||proposal.capacity>200||(proposal.capacity===trip?.capacity&&executionScope!=='SAME_DAY_DELAY'))add('capacity-value','容量须为1—200的整数且与当前容量不同');
 if(w.execution)add('executed','本方案已有执行回执，请查看原结果');
 if(w.executionDrills?.some(r=>['PREPARED','RUNNING','INTERRUPTED'].includes(r.state)))add('active-drill','请先完成或回滚未结束的隔离演练');
 // Also inspect detailed facts: aggregate checks cannot hide mismatched/orphan relationships.
 for(const key of ['tickets','checkins','releases','refunds','corrections','restrictions','dispatch','freight'] as const)if((c.links[key]===null||c.links[key]!.length)&&!(c.capacityPreservation?.safe&&['tickets','refunds','releases','restrictions','corrections','checkins','dispatch'].includes(key)))add('execution:'+key,'已有或未知的'+linkLabels[key]+'关联，当前暂不支持执行');
 if(g.trial.segments.some(s=>s.before===null||s.projected!==s.before||s.shortfall!==0))add('occupancy','分段占座不一致或容量不足，不能执行');
 return {token:factHash({protocol:'local-ticket-change-v4',source:g.token,blockers}),ready:blockers.length===0,blockers,simulationReportId:g.simulationReportId,preflightReportId:g.preflightReportId};
}
export function executionView(w:Workflow,p:Principal,c:SimulationContext){
 const a=scope(p);if(a.user)throw new ForbiddenException('执行核对仅限业务人员');const gate=executionGate(w,c),r=w.execution;
 return {preservation:c.capacityPreservation?{safe:c.capacityPreservation.safe,tickets:c.capacityPreservation.tickets,closedRefunds:c.capacityPreservation.closedRefunds,successfulRefunds:c.capacityPreservation.successfulRefunds,releasedTickets:c.capacityPreservation.releasedTickets,blockers:c.capacityPreservation.blockers}:null,mode:tripExecutionScope(w.plan,c.trip)==='SAME_DAY_DELAY'?'LOCAL_SAME_DAY_DELAY':'LOCAL_CAPACITY',gate,canExecute:a.submit&&gate.ready,receipt:r?{...r,intact:intact(r),currentMatches:!!c.trip&&factHash(c.trip)===factHash(r.after)}:null,
  beforeCapacity:c.trip?.capacity??null,targetCapacity:w.plan.preview.proposal.capacity,beforeDeparture:c.trip?.departureAt??null,targetDeparture:w.plan.preview.proposal.stopTimes[0]?.departureAt??null,
  notice:'执行会修改本地班次容量或同日延后时刻并关闭流程。同日延后同步有效订单时刻、保留原付款截止和金额；已受理退票费率及完成纠错历史保持。原票券、款项和占座不变，站内通知随执行保存；处理中售后和不支持的业务关联仍阻塞；同日延后还要求未核销、未派车。结果未明请查询回执或重试原请求。'};
}
// Caller holds CatalogService BEGIN IMMEDIATE, including current facts and the workflow receipt write.
export function executeCapacity(db:DatabaseSync,w:Workflow,p:Principal,input:unknown,c:SimulationContext){
 if(!db.isTransaction)throw new Error('容量执行必须在业务事务内');
 if(!scope(p).submit)throw new ForbiddenException('仅运营可执行容量调整');
 const d=requestInput(input),prior=replay(w,p,d,'EXECUTION_COMMIT');
 if(prior.old){if(!w.execution||!intact(w.execution))throw new ConflictException('执行回执不一致，请保留记录排查');return w;}
 if(w.execution||w.status!=='COLLECTING'||d.version!==w.version)throw new ConflictException('流程已执行或版本变化，请查看最新回执');
 if(d.acknowledged!==true)throw new BadRequestException('请确认将修改本地班次容量');
 const message=note(d.note),gate=executionGate(w,c);
 if(!gate.ready||d.token!==gate.token)throw new ConflictException('当前事实、试算或独立复核已变化，不能执行');
 requireRunningTrip(db,w.tripId);
 const row=db.prepare("SELECT body FROM catalog_items WHERE kind='trips' AND id=?").get(w.tripId);
 if(!row||factHash(JSON.parse(String(row.body)))!==factHash(c.trip))throw new ConflictException('班次版本已变化');
 const before=structuredClone(c.trip!),at=new Date().toISOString(),delay=tripExecutionScope(w.plan,c.trip)==='SAME_DAY_DELAY',after={...before,capacity:w.plan.preview.proposal.capacity,...(delay?{stopTimes:structuredClone(w.plan.preview.proposal.stopTimes),departureAt:w.plan.preview.proposal.stopTimes[0].departureAt}:{}),version:before.version+1,updatedAt:at};
 const expectedLinks=structuredClone(c.links),orderChanges:NonNullable<ExecutionReceipt['orderChanges']>=[];
 if(delay)for(const row of expectedLinks.orders){const o=row.body,released=expectedLinks.releases?.filter(r=>r.order_id===row.id).length||0;if(!['HELD','SOLD'].includes(o.inventoryStatus)||released===o.passengers.length)continue;const stop=after.stopTimes!.find(s=>s.stationId===o.selection.from.id);if(!stop)throw new ConflictException('原上车站已变化');const original=structuredClone(o.selection);o.selection={...o.selection,departureAt:stop.departureAt,originDepartureAt:after.departureAt,cutoffAt:new Date(Date.parse(stop.departureAt)-cutoffBeforeDeparture()).toISOString()};orderChanges.push({orderId:row.id,before:original,after:structuredClone(o.selection)});db.prepare('UPDATE bus_orders SET body=? WHERE id=?').run(JSON.stringify(o),row.id);db.prepare('INSERT INTO bus_order_events(order_id,actor_id,action,created_at) VALUES(?,?,?,?)').run(row.id,p.identity.id,'SAME_DAY_DELAY_APPLIED',at);ticketNotice(db,row.id,'delay:'+w.id+':'+row.id,'班次延后已生效','本人已同意的发车时刻调整已生效，请在订单核对最新上车时间；原票价及付款截止保持');}

 db.prepare("UPDATE catalog_items SET body=? WHERE kind='trips' AND id=?").run(JSON.stringify(after),w.tripId);
 db.prepare('INSERT INTO catalog_audit(actor_id,kind,item_id,before_json,after_json,created_at) VALUES(?,?,?,?,?,?)').run(p.identity.id,'trips',w.tripId,JSON.stringify(before),JSON.stringify(after),at);
 const body:Omit<ExecutionReceipt,'hash'>={id:randomUUID(),mode:delay?'LOCAL_SAME_DAY_DELAY':'LOCAL_CAPACITY',state:'COMMITTED',...(delay?{orderChanges,preservedInvariantHash:c.capacityPreservation?.invariantToken}:{}),actor:p.identity.id,at,note:message,...(c.capacityPreservation?{preservedTicketFactsHash:c.capacityPreservation.token,preservedTickets:c.capacityPreservation.tickets,preservedClosedRefunds:c.capacityPreservation.closedRefunds,preservedSuccessfulRefunds:c.capacityPreservation.successfulRefunds,preservedReleasedTickets:c.capacityPreservation.releasedTickets}:{}),sourceToken:gate.token,simulationReportId:gate.simulationReportId!,preflightReportId:gate.preflightReportId!,before,after,preservedLinksHash:factHash(expectedLinks),segments:c.impact!.segments!.map(s=>({fromId:s.fromId,toId:s.toId,occupied:s.occupied,capacity:after.capacity,remaining:after.capacity-s.occupied}))};
 const updated=structuredClone(w);updated.execution={...body,hash:receiptHash(body)};updated.status='EXECUTED';updated.version++;
 updated.events.push({actor:p.identity.id,action:'EXECUTION_COMMIT',at,note:message});updated.requests.push(prior.entry);return updated;
}
