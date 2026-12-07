import {BadRequestException,ConflictException,ForbiddenException,NotFoundException} from '@nestjs/common';
import {createHash} from 'node:crypto';
import type {Principal} from './access.js';
import type {ChangePlan} from './catalog-adjustment.js';
import type {Coordination,Checkpoint,PreflightReport} from './trip-change-readiness.js';
import type {SimulationReport} from './trip-change-simulation.js';
import type {ExecutionDrill} from './trip-change-drill.js';
import type {ExecutionReceipt} from './trip-change-execution.js';
export const workflowSchema=`CREATE TABLE IF NOT EXISTS cloud_trip_change_workflows (appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,trip_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,body JSON NOT NULL,PRIMARY KEY(appid,id),INDEX change_workflow_trip(appid,trip_id)) ENGINE=InnoDB`;
export const localWorkflowSchema='CREATE TABLE IF NOT EXISTS trip_change_workflows(id TEXT PRIMARY KEY,trip_id TEXT NOT NULL,body TEXT NOT NULL);';
export const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export type Choice='ACCEPT'|'CONTACT'|'REFUND_REQUEST';
export interface Recipient {id:string;ownerId:string;orderId:string;orderNo:string;label:string;from:string;to:string;until:string;canAccept:boolean;choice:Choice|null;choiceVersion:number;chosenAt:string|null}
export interface Workflow {id:string;tripId:string;plan:ChangePlan;createdBy:string;createdAt:string;status:'PENDING_REVIEW'|'COLLECTING'|'REJECTED'|'CANCELLED'|'EXECUTED';version:number;audienceDigest:string;recipients:Recipient[];events:{actor:string;action:string;at:string;note:string;recipientId?:string;choice?:Choice}[];requests:{actor:string;key:string;hash:string}[];coordination?:Coordination[];checkpoints?:Checkpoint[];preflightReports?:PreflightReport[];simulationReports?:SimulationReport[];executionDrills?:ExecutionDrill[];execution?:ExecutionReceipt}
export function scope(p:Principal){if(!p.identity.enabled||!p.identity.roles.includes(p.role))throw new ForbiddenException();const has=(v:string)=>p.identity.permissions.includes(v);if(p.role==='USER'&&has('own.orders'))return {user:true,submit:false,review:false,coordinate:false};if(p.role==='ADMIN'&&(has('admin.catalog')||has('admin.dispatch')||has('admin.support')))return {user:false,submit:has('admin.catalog'),review:has('admin.dispatch'),coordinate:has('admin.catalog')||has('admin.support')};throw new ForbiddenException('无班次调整流程权限');}
function obj(v:unknown){if(!v||typeof v!=='object'||Array.isArray(v))throw new BadRequestException('请提交有效表单');return v as Record<string,unknown>;}
export function note(v:unknown){if(typeof v!=='string'||!v.trim()||v.trim().length>200||/[\x00-\x1f\x7f]/.test(v))throw new BadRequestException('请填写200字以内的处理说明');return v.trim();}
export function requestInput(v:unknown){const d=obj(v);if(typeof d.requestKey!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(d.requestKey))throw new BadRequestException('请求标识无效');return d;}
export function replay(w:Workflow,p:Principal,d:Record<string,unknown>,action:string){const old=w.requests.find(r=>r.actor===p.identity.id&&r.key===d.requestKey);const hash=digest({action,input:d});if(old&&old.hash!==hash)throw new ConflictException('同一请求不能修改内容');return {old,entry:{actor:p.identity.id,key:String(d.requestKey),hash}};}
export function visible(w:Workflow,p:Principal){const s=scope(p);return !s.user||(w.status!=='PENDING_REVIEW'&&w.status!=='REJECTED'&&w.recipients.some(r=>r.ownerId===p.identity.id));}
export function view(w:Workflow,p:Principal,fresh:boolean){const s=scope(p);if(!visible(w,p))throw new NotFoundException('调整记录不存在');const people=w.recipients.filter(r=>!s.user||r.ownerId===p.identity.id).map(({ownerId,...r})=>({...r,canRespond:w.status==='COLLECTING'&&fresh&&Date.parse(r.until)>Date.now()}));
 return {canPrepare:!s.user,id:w.id,tripId:w.tripId,status:w.status,version:w.version,createdAt:w.createdAt,reason:w.plan.preview.proposal.reason,changes:w.plan.preview.changes,stale:w.status!=='EXECUTED'&&!fresh,recipients:people,counts:s.user?null:{total:people.length,pending:people.filter(r=>!r.choice).length,accepted:people.filter(r=>r.choice==='ACCEPT').length,contact:people.filter(r=>r.choice==='CONTACT').length,refundRequested:people.filter(r=>r.choice==='REFUND_REQUEST').length},events:w.events.filter(e=>!s.user||(e.action==='CHOOSE'&&e.actor===p.identity.id)).map(({actor,...e})=>e),canReview:!s.user&&s.review&&w.createdBy!==p.identity.id&&w.status==='PENDING_REVIEW',canCancel:!s.user&&s.submit&&['PENDING_REVIEW','COLLECTING'].includes(w.status),execution:w.execution?{id:w.execution.id,mode:w.execution.mode,state:w.execution.state,at:w.execution.at,beforeCapacity:w.execution.before.capacity,afterCapacity:w.execution.after.capacity}:null,notice:w.status==='EXECUTED'?'本地容量调整已执行，原时刻、订单及款项保持。查看执行回执了解结果。':'审核通过仅开放意向登记，不代表已改班。意向可修改，未回应不视为同意；希望退票不等于已提交退票申请或已退款。'};
}
export function submit(plan:ChangePlan,recipients:Recipient[],audienceDigest:string,p:Principal,input:unknown,all:Workflow[],fresh:boolean){const s=scope(p);if(!s.submit)throw new ForbiddenException('仅运营可提交审批');const d=requestInput(input),old=all.find(w=>w.id===plan.id);
 if(old){if(replay(old,p,d,'SUBMIT').old)return old;throw new ConflictException('该草稿已提交，请查看原审批或另存新稿');}
 if(!fresh)throw new ConflictException('草稿基线或关联影响已变化，请重新预览并另存新稿');
 if(all.some(w=>w.tripId===plan.tripId&&['PENDING_REVIEW','COLLECTING'].includes(w.status)))throw new ConflictException('本班次已有进行中的调整，请先撤回再提交新稿');
 const w:Workflow={id:plan.id,tripId:plan.tripId,plan,createdBy:p.identity.id,createdAt:new Date().toISOString(),status:'PENDING_REVIEW',version:1,audienceDigest,recipients,events:[],requests:[]};
 w.events.push({actor:p.identity.id,action:'SUBMIT',at:w.createdAt,note:'提交独立草稿审批'});w.requests.push(replay(w,p,d,'SUBMIT').entry);return w;
}
export function mutate(w:Workflow,p:Principal,action:string,input:unknown,fresh:boolean){const s=scope(p),d=requestInput(input);
 if(action==='REVIEW'&&!s.review||action==='CANCEL'&&!s.submit||action==='CHOOSE'&&!s.user)throw new ForbiddenException();
 if(!visible(w,p))throw new NotFoundException('调整记录不存在');
 const previous=replay(w,p,d,action);if(previous.old)return w;
 const at=new Date().toISOString();
 if(action==='CHOOSE'){
  const r=w.recipients.find(r=>r.id===d.recipientId&&r.ownerId===p.identity.id);if(!r)throw new NotFoundException('乘客记录不存在');
  if(w.status!=='COLLECTING'||!fresh||Date.parse(r.until)<=Date.now())throw new ConflictException('方案已关闭、基线已变化或已到发车时间，请联系运营');
  if(d.choiceVersion!==r.choiceVersion)throw new ConflictException('乘客意向已更新，请刷新核对');
  if(!['ACCEPT','CONTACT','REFUND_REQUEST'].includes(String(d.choice))||d.acknowledged!==true)throw new BadRequestException('请逐位选择意向并确认说明');
  if(d.choice==='ACCEPT'&&!r.canAccept)throw new ConflictException('拟方案不再提供原乘车区间，请选择协调或希望退票');
  r.choice=d.choice as Choice;r.choiceVersion++;r.chosenAt=at;w.events.push({actor:p.identity.id,action,at,note:'订票账号提交该乘客意向',recipientId:r.id,choice:r.choice});
 }else{
  if(d.version!==w.version)throw new ConflictException('审批记录已更新，请刷新核对');const reason=note(d.note);
  if(action==='REVIEW'){
   if(w.createdBy===p.identity.id)throw new ForbiddenException('提交人与审核人须为不同账号');
   if(w.status!=='PENDING_REVIEW')throw new ConflictException('该记录已审核或撤回');
   if(d.decision!=='APPROVE'&&d.decision!=='REJECT')throw new BadRequestException('请选择通过或驳回');
   if(d.decision==='APPROVE'&&!fresh)throw new ConflictException('班次、影响或乘客清单已变化，请驳回后重新拟稿');
   w.status=d.decision==='APPROVE'?'COLLECTING':'REJECTED';
  }else if(action==='CANCEL') {if(!['PENDING_REVIEW','COLLECTING'].includes(w.status))throw new ConflictException('该记录已关闭');w.status='CANCELLED';}
  else throw new BadRequestException('不支持的操作');
  w.events.push({actor:p.identity.id,action:action==='REVIEW'?String(d.decision):action,at,note:reason});
 }
 w.version++;w.requests.push(previous.entry);return w;
}
export function recipientsFor(plan:ChangePlan,orders:{ownerId:string;order:any;extra:unknown;excluded:string[]}[]){
 const recipients:Recipient[]=[],snapshots:unknown[]=[];
 for(const row of orders.sort((a,b)=>a.order.id.localeCompare(b.order.id))){const o=row.order;
  if(!['HELD','SOLD'].includes(o.inventoryStatus)||['CANCELLED','EXPIRED'].includes(o.status))continue;
  if(o.inventoryStatus==='HELD'&&Date.parse(o.reservation?.paymentDeadline)<=Date.now())continue;
  if(!Array.isArray(o.passengers)||!o.passengers.length||o.passengers.some((p:any)=>!p.id)||new Set(o.passengers.map((p:any)=>p.id)).size!==o.passengers.length)throw new ConflictException('有效订单的乘客快照不完整，请先协调核对');
  snapshots.push({owner:row.ownerId,order:o,extra:row.extra});
  for(const [index,person] of (o.passengers||[]).entries()){
   if(!person.id||row.excluded.includes(person.id))continue;
   const from=o.selection.from.id,to=o.selection.to.id,route=plan.preview.after.route,stops=plan.preview.proposal.stopTimes,departure=stops.find(t=>t.stationId===from)?.departureAt;
   const until=new Date(Math.min(Date.parse(o.selection.departureAt),departure?Date.parse(departure):Infinity)).toISOString();
   recipients.push({id:digest([o.id,person.id]),ownerId:row.ownerId,orderId:o.id,orderNo:o.orderNo,label:'第'+(index+1)+'位乘客',from:o.selection.from.name,to:o.selection.to.name,until,canAccept:plan.preview.proposal.enabled&&route.stationIds.indexOf(from)>=0&&route.stationIds.indexOf(to)>route.stationIds.indexOf(from),choice:null,choiceVersion:0,chosenAt:null});
  }
 }
 return {recipients,audienceDigest:digest(snapshots)};
}
