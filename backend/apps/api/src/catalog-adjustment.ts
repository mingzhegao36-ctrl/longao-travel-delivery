import { cutoffBeforeDeparture } from './ticket-sale-settings.js';
import {BadRequestException,ConflictException,NotFoundException} from '@nestjs/common';
import {createHash,randomUUID} from 'node:crypto';
import type {Trip,Route,Station} from './catalog.service.js';
import type {impactSnapshot} from './catalog-impact.js';
import {validateSchedule,type StopTime} from './sale-policy.js';

export const adjustmentSchema=`CREATE TABLE IF NOT EXISTS cloud_trip_change_plans (appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,trip_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,actor_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,request_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,input_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,created_ms BIGINT NOT NULL,body JSON NOT NULL,PRIMARY KEY(appid,id),UNIQUE KEY change_request(appid,actor_id,request_key),INDEX change_trip(appid,trip_id,created_ms,id)) ENGINE=InnoDB`;
export const localAdjustmentSchema=`CREATE TABLE IF NOT EXISTS trip_change_plans(id TEXT PRIMARY KEY,trip_id TEXT NOT NULL,actor_id TEXT NOT NULL,request_key TEXT NOT NULL,input_hash TEXT NOT NULL,created_ms INTEGER NOT NULL,body TEXT NOT NULL,UNIQUE(actor_id,request_key)); CREATE INDEX IF NOT EXISTS trip_change_plans_trip ON trip_change_plans(trip_id,created_ms,id);`;
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function object(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))throw new BadRequestException('请提交有效调整方案');return v as Record<string,unknown>;}
export function sourceRevision(trip:Trip,routes:Route[],stations:Station[]) {
 const route=routes.find(r=>r.id===trip.routeId);if(!route)throw new NotFoundException('原线路不存在');
 return hash({trip,route,stations:route.stationIds.map(id=>stations.find(s=>s.id===id)||null)});
}
export function adjustmentContext(trip:Trip,routes:Route[],stations:Station[]) {return {trip,routes,stations,sourceRevision:sourceRevision(trip,routes,stations),notice:'编辑与保存仅生成调整草稿；不修改正在销售的班次、订单或库存。'};}
type Impact=ReturnType<typeof impactSnapshot>;
export interface Proposal {routeId:string;routeVersion:number;capacity:number;enabled:boolean;reason:string;stopTimes:StopTime[]}
export function previewAdjustment(trip:Trip,routes:Route[],stations:Station[],impact:Impact,input:unknown) {
 const d=object(input),p=object(d.proposal),revision=sourceRevision(trip,routes,stations);
 if(typeof d.sourceRevision!=='string'||!/^[a-f0-9]{64}$/.test(d.sourceRevision))throw new BadRequestException('原班次快照标识无效');
 if(d.sourceRevision!==revision)throw new ConflictException('原班次、线路或站点已更新，请重新载入后拟定方案');
 if(Object.keys(p).some(k=>!['routeId','routeVersion','capacity','enabled','reason','stopTimes'].includes(k)))throw new BadRequestException('方案包含不支持的调整字段');
 const route=routes.find(r=>r.id===p.routeId),beforeRoute=routes.find(r=>r.id===trip.routeId)!;
 if(!route)throw new NotFoundException('拟调整线路不存在');
 if(p.routeVersion!==route.version)throw new ConflictException('目标线路已更新，请重新载入');
 if(typeof p.capacity!=='number'||!Number.isSafeInteger(p.capacity)||p.capacity<1||p.capacity>200||typeof p.enabled!=='boolean')throw new BadRequestException('容量须为1至200的整数，并填写启用状态');
 if(typeof p.reason!=='string'||!p.reason.trim()||p.reason.trim().length>200||/[\x00-\x1f\x7f]/.test(p.reason))throw new BadRequestException('请填写200字以内的调整原因');
 validateSchedule(route.stationIds,p.stopTimes as StopTime[]);
 if(route.stationIds.some(id=>!stations.some(s=>s.id===id)))throw new BadRequestException('目标线路站点资料不完整');
 const proposal:Proposal={routeId:route.id,routeVersion:route.version,capacity:p.capacity,enabled:p.enabled,reason:p.reason.trim(),stopTimes:(p.stopTimes as StopTime[]).map(s=>({stationId:s.stationId,arrivalAt:s.arrivalAt,departureAt:s.departureAt}))};
 const changes:{key:string;label:string;before:string;after:string}[]=[];
 const add=(key:string,label:string,before:string,after:string)=>{if(before!==after)changes.push({key,label,before,after});};
 if(beforeRoute.id!==route.id)changes.push({key:'route',label:'所属线路',before:beforeRoute.name,after:route.name+(route.name===beforeRoute.name?'（另一线路）':'')});
 add('capacity','计划容量',String(trip.capacity),String(proposal.capacity));add('enabled','售卖状态',trip.enabled?'启用':'停用',proposal.enabled?'启用':'停用');
 const cutoff=(s:StopTime|undefined)=>s?new Date(Date.parse(s.departureAt)-cutoffBeforeDeparture()+28800000).toISOString().slice(0,19)+'+08:00':'未配置';
 for(const id of new Set([...beforeRoute.stationIds,...route.stationIds])){
  const name=stations.find(s=>s.id===id)?.name||id,bi=beforeRoute.stationIds.indexOf(id),ai=route.stationIds.indexOf(id),b=trip.stopTimes?.find(s=>s.stationId===id),a=proposal.stopTimes.find(s=>s.stationId===id);
  add(id+':position',name+' · 站序',bi<0?'不经停':String(bi+1),ai<0?'不经停':String(ai+1));
  add(id+':arrival',name+' · 到站',b?.arrivalAt||'未配置',a?.arrivalAt||'不经停');add(id+':departure',name+' · 发车',b?.departureAt||'未配置',a?.departureAt||'不经停');
  add(id+':cutoff',name+' · 停售',bi<0||bi===beforeRoute.stationIds.length-1?'非上车站':cutoff(b),ai<0||ai===route.stationIds.length-1?'非上车站':cutoff(a));
 }
 if(!changes.length)throw new BadRequestException('方案与当前班次一致，请先修改需要调整的内容');
 const warnings:string[]=['本结果不是变更批准或执行凭据；保存仅留存草稿。'];
 const routeChanged=route.id!==beforeRoute.id||JSON.stringify(route.stationIds)!==JSON.stringify(beforeRoute.stationIds);
 if(routeChanged)warnings.push('更换线路或站序后，原占座不能直接映射到新路段；须另行安排库存迁移、区间价格及订单处理。');
 if(!routeChanged&&impact.occupancyFloor!==null&&proposal.capacity<impact.occupancyFloor)warnings.push('拟定容量低于当前有效占座，不能直接执行减容。');
 if(impact.checks.some(c=>c.key==='orders'&&(c.count??0)>0))warnings.push('已有历史订单；原票价、逐票快照、退票与核销截止不能随草稿改写。');
 for(const key of ['occupiedOrders','dispatch','freight']){const c=impact.checks.find(c=>c.key===key);if(c&&(c.count??0)>0)warnings.push(c.label+'存在，须完成乘客/资源/货运协调后另行执行。');}
 if(impact.checks.some(c=>c.count===null))warnings.push('部分关联业务未接入，影响未知，不能认定为零影响。');
 if(!proposal.enabled)warnings.push('拟停售不等于整班停运，不自动取消订单或退款。');
 if(proposal.enabled&&(!route.enabled||route.stationIds.some(id=>!stations.find(s=>s.id===id)?.enabled)))warnings.push('目标线路或站点已停用，当前不能直接启用班次。');
 if(proposal.enabled&&(Date.parse(proposal.stopTimes.at(-2)!.departureAt)-cutoffBeforeDeparture()<=Date.now()||Date.parse(proposal.stopTimes[0].departureAt)>Date.now()+366*86400000))warnings.push('拟定时刻不满足当前启用窗口，不能直接发布。');
 const {capturedAt,...stableImpact}=impact;
 const result={sourceRevision:revision,proposal,before:{trip,route:beforeRoute},after:{route,stations:route.stationIds.map(id=>stations.find(s=>s.id===id)!)},changes,warnings,impact:stableImpact,capacityProjection:!routeChanged&&impact.segments?impact.segments.map(s=>({...s,proposedCapacity:proposal.capacity,shortfall:Math.max(0,s.occupied-proposal.capacity)})):null};
 return {...result,previewToken:hash(result),capturedAt};
}
export type AdjustmentPreview=ReturnType<typeof previewAdjustment>;
export interface ChangePlan {id:string;tripId:string;state:'DRAFT';parentId:string|null;createdAt:string;createdBy:string;preview:AdjustmentPreview}
export function saveInput(input:unknown) {
 const d=object(input);if(typeof d.requestKey!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(d.requestKey)||typeof d.previewToken!=='string'||!/^[a-f0-9]{64}$/.test(d.previewToken))throw new BadRequestException('保存请求标识或预览标识无效');
 if(d.parentId!==undefined&&d.parentId!==null&&(typeof d.parentId!=='string'||!/^[-a-f0-9]{36}$/.test(d.parentId)))throw new BadRequestException('原草稿标识无效');
 return {data:d,key:d.requestKey,inputHash:hash({sourceRevision:d.sourceRevision,proposal:d.proposal,previewToken:d.previewToken,parentId:d.parentId??null})};
}
export function checkReplay(row:{input_hash:string;body:unknown}|undefined,inputHash:string):ChangePlan|null {if(!row)return null;if(row.input_hash!==inputHash)throw new ConflictException('同一保存请求不能修改方案内容');return typeof row.body==='string'?JSON.parse(row.body):row.body as ChangePlan;}
export function newPlan(tripId:string,actor:string,preview:AdjustmentPreview,input:Record<string,unknown>):ChangePlan {
 if(input.previewToken!==preview.previewToken)throw new ConflictException('方案或关联影响已变化，请重新预览');
 return {id:randomUUID(),tripId,state:'DRAFT',parentId:input.parentId as string||null,createdAt:new Date().toISOString(),createdBy:actor,preview};
}
