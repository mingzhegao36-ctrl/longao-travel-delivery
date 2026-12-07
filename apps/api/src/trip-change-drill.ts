import {BadRequestException,ConflictException,ForbiddenException,NotFoundException} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {factHash} from './trip-change-links.js';
import {simulate,type SimulationContext} from './trip-change-simulation.js';
import {preflight} from './trip-change-readiness.js';
import {scope,note,requestInput,replay,type Workflow} from './trip-change-workflow.js';
import type {Principal} from './access.js';

const steps=[{key:'CATALOG',label:'演练班次配置迁移'},{key:'INVENTORY',label:'演练分段库存迁移'},{key:'ORDER_SCHEDULES',label:'演练订单时刻映射'},{key:'VERIFY',label:'核对演练目标快照'}] as const;
type Image={catalog:{routeId:string;capacity:number;enabled:boolean;stopTimes:unknown};inventory:{fromId:string;toId:string;capacity:number;occupied:number|null}[];orders:{id:string;departureAt:string|null;paymentDeadline:string|null}[]};
type DrillState='PREPARED'|'RUNNING'|'INTERRUPTED'|'COMPLETED'|'ROLLED_BACK';
export interface ExecutionDrill {
 id:string;mode:'LOCAL_REHEARSAL';executionEnabled:false;state:DrillState;version:number;createdBy:string;createdAt:string;note:string;
 sourceToken:string;simulationReportId:string;preflightReportId:string;protocolHash:string;
 before:Image;target:Image;working:Image;cursor:number;receipts:{index:number;key:string;beforeHash:string;afterHash:string}[];
 fault:{step:number;phase:'NONE'|'BEFORE'|'AFTER';consumed:boolean};
 journal:{seq:number;action:string;step:number;actor:string;at:string;state:DrillState;imageHash:string;note:string}[];
}
const live=(r:ExecutionDrill)=>['PREPARED','RUNNING','INTERRUPTED'].includes(r.state);
function imageAt(r:ExecutionDrill,cursor:number){const im=structuredClone(r.before);if(cursor>=1)im.catalog=structuredClone(r.target.catalog);if(cursor>=2)im.inventory=structuredClone(r.target.inventory);if(cursor>=3)im.orders=structuredClone(r.target.orders);return im;}
const protocolHash=(r:Pick<ExecutionDrill,'sourceToken'|'simulationReportId'|'preflightReportId'|'before'|'target'|'fault'>)=>factHash({schema:1,steps,sourceToken:r.sourceToken,simulationReportId:r.simulationReportId,preflightReportId:r.preflightReportId,before:r.before,target:r.target,fault:{step:r.fault.step,phase:r.fault.phase}});
function verifyJournal(r:ExecutionDrill){
 if(r.protocolHash!==protocolHash(r)||!Number.isInteger(r.cursor)||r.cursor<0||r.cursor>steps.length||r.receipts.length!==r.cursor)throw new ConflictException('演练协议或回执不一致，须保留记录排查');
 for(const [i,receipt]of r.receipts.entries())if(receipt.index!==i||receipt.key!==steps[i].key||receipt.beforeHash!==factHash(imageAt(r,i))||receipt.afterHash!==factHash(imageAt(r,i+1)))throw new ConflictException('演练步骤回执不一致，禁止盲目续跑');
 const expected=r.state==='ROLLED_BACK'?r.before:imageAt(r,r.cursor);if(factHash(r.working)!==factHash(expected))throw new ConflictException('演练工作快照与持久回执不一致');
 const last=r.journal.at(-1);if(r.journal.length!==r.version||r.journal.some((j,i)=>j.seq!==i+1||!Number.isInteger(j.step)||j.step<0||j.step>r.cursor||j.imageHash!==factHash(j.state==='ROLLED_BACK'?r.before:imageAt(r,j.step)))||!last||last.state!==r.state||last.step!==r.cursor||last.imageHash!==factHash(r.working)||(r.state==='COMPLETED'&&r.cursor!==steps.length)||(r.state==='PREPARED'&&r.cursor!==0))throw new ConflictException('演练日志与进度不一致，须保留记录排查');
}
export function drillGate(w:Workflow,c:SimulationContext){
 const s=simulate(w,c),p=preflight(w,c),simulation=w.simulationReports?.at(-1),review=w.preflightReports?.at(-1),blockers=[...s.blockers];
 if(!simulation||simulation.snapshot.token!==s.token||simulation.snapshot.outcome!=='SIMULATED')blockers.push({key:'saved-trial',label:'须先保存当前无阻塞的试算记录'});
 if(!review||review.token!==p.token||review.outcome!=='CHECKS_COMPLETE')blockers.push({key:'saved-review',label:'须先由独立调度保存当前有效复核'});
 const token=factHash({trial:s.token,simulation:simulation?.id??null,review:review?.id??null,reviewToken:p.token,blockers});
 return {token,blockers,ready:blockers.length===0,simulationReportId:simulation?.id??null,preflightReportId:review?.id??null,trial:s};
}
export function drillView(w:Workflow,p:Principal,c:SimulationContext){const access=scope(p);if(access.user)throw new ForbiddenException('执行演练仅限业务人员');const g=drillGate(w,c),write=access.submit||access.review;
 return {gate:{token:g.token,blockers:g.blockers,ready:g.ready},steps,canCreate:write&&g.ready&&!w.executionDrills?.some(live),mode:'LOCAL_REHEARSAL',executionEnabled:false,
  notice:'仅修改隔离演练快照及日志，不写班次、订单、库存或资金。中断后按已保存回执恢复；演练完成不代表真实迁移已执行。',
  drills:(w.executionDrills||[]).slice(-20).reverse().map(r=>{let intact=true;try{verifyJournal(r);}catch{intact=false;}const stale=r.sourceToken!==g.token;
   return {...r,stale,intact,canAdvance:write&&intact&&!stale&&g.ready&&['PREPARED','RUNNING'].includes(r.state),canResume:write&&intact&&!stale&&g.ready&&r.state==='INTERRUPTED',canRollback:write&&intact&&r.state!=='ROLLED_BACK',steps:steps.map((s,i)=>({...s,done:i<r.cursor}))};})};
}
export function drillMutation(original:Workflow,p:Principal,action:string,input:unknown,c:SimulationContext){
 const access=scope(p);if(!(access.submit||access.review))throw new ForbiddenException('仅运营或调度可操作执行演练');const d=requestInput(input),prior=replay(original,p,d,action);if(prior.old)return original;
 if(d.version!==original.version)throw new ConflictException('流程已更新，请刷新演练状态');const message=note(d.note),w=structuredClone(original),at=new Date().toISOString(),actor=p.identity.id;let r:ExecutionDrill;
 if(action==='DRILL_CREATE'){
  const g=drillGate(w,c);if(!g.ready||d.token!==g.token)throw new ConflictException('缺少有效试算/独立复核或事实已变化');if(w.executionDrills?.some(live))throw new ConflictException('已有未结束演练，请先恢复或回滚');
  if(!['NONE','BEFORE','AFTER'].includes(String(d.faultPhase))||!Number.isInteger(d.faultStep)||Number(d.faultStep)<0||Number(d.faultStep)>=steps.length)throw new BadRequestException('请选择有效的演练中断位置');
  const proposal=w.plan.preview.proposal,trial=g.trial;
  const before:Image={catalog:{routeId:c.trip!.routeId,capacity:c.trip!.capacity,enabled:c.trip!.enabled,stopTimes:structuredClone(c.trip!.stopTimes)},inventory:c.impact!.segments!.map(s=>({fromId:s.fromId,toId:s.toId,capacity:s.capacity,occupied:s.occupied})),orders:trial.orders.filter(o=>o.occupied).map(o=>({id:o.id,departureAt:o.beforeDeparture,paymentDeadline:o.paymentDeadline}))};
  const target:Image={catalog:{routeId:proposal.routeId,capacity:proposal.capacity,enabled:proposal.enabled,stopTimes:structuredClone(proposal.stopTimes)},inventory:trial.segments.map(s=>({fromId:s.fromId,toId:s.toId,capacity:s.capacity,occupied:s.projected})),orders:trial.orders.filter(o=>o.occupied).map(o=>({id:o.id,departureAt:o.afterDeparture,paymentDeadline:o.paymentDeadline}))};
  r={id:randomUUID(),mode:'LOCAL_REHEARSAL',executionEnabled:false,state:'PREPARED',version:1,createdBy:actor,createdAt:at,note:message,sourceToken:g.token,simulationReportId:g.simulationReportId!,preflightReportId:g.preflightReportId!,protocolHash:'',before,target,working:structuredClone(before),cursor:0,receipts:[],fault:{step:Number(d.faultStep),phase:d.faultPhase as ExecutionDrill['fault']['phase'],consumed:false},journal:[]};r.protocolHash=protocolHash(r);(w.executionDrills??=[]).push(r);
 }else{
  r=w.executionDrills?.find(r=>r.id===d.drillId)!;if(!r)throw new NotFoundException('演练记录不存在');if(d.drillVersion!==r.version)throw new ConflictException('演练进度已变化，请查看回执后再操作');verifyJournal(r);
  if(action==='DRILL_ROLLBACK'){
   if(r.state==='ROLLED_BACK')throw new ConflictException('该演练已回滚');r.working=structuredClone(r.before);r.state='ROLLED_BACK';
  }else{
   const g=drillGate(w,c);if(!g.ready||r.sourceToken!==g.token||d.token!==g.token)throw new ConflictException('业务事实、试算或复核已变化，禁止续跑；可回滚演练后重新准备');
   if(action==='DRILL_RESUME'){if(r.state!=='INTERRUPTED')throw new ConflictException('仅可恢复已中断的演练');r.state=r.cursor===steps.length?'COMPLETED':'RUNNING';}
   else if(action==='DRILL_ADVANCE'){
    if(!['PREPARED','RUNNING'].includes(r.state)||r.cursor>=steps.length)throw new ConflictException('当前不能推进演练步骤');const cursor=r.cursor,inject=!r.fault.consumed&&r.fault.step===cursor;
    if(inject&&r.fault.phase==='BEFORE'){r.fault.consumed=true;r.state='INTERRUPTED';}
    else{const next=imageAt(r,cursor+1);if(cursor===steps.length-1&&factHash(next)!==factHash(r.target))throw new ConflictException('演练目标核对失败');r.receipts.push({index:cursor,key:steps[cursor].key,beforeHash:factHash(r.working),afterHash:factHash(next)});r.working=next;r.cursor++;r.state=r.cursor===steps.length?'COMPLETED':'RUNNING';if(inject&&r.fault.phase==='AFTER'){r.fault.consumed=true;r.state='INTERRUPTED';}}
   }else throw new BadRequestException('不支持的演练操作');
  }
  r.version++;
 }
 r.journal.push({seq:r.journal.length+1,action,step:r.cursor,actor,at,state:r.state,imageHash:factHash(r.working),note:message});verifyJournal(r);w.version++;w.events.push({actor,action,at,note:message});w.requests.push(prior.entry);return w;
}
