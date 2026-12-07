import {BadRequestException,ConflictException,ForbiddenException,NotFoundException} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {digest,scope,note,requestInput,replay,type Workflow} from './trip-change-workflow.js';
import type {Principal} from './access.js';
import type {Trip,Route,Station} from './catalog.service.js';
import type {impactSnapshot} from './catalog-impact.js';
import type {CapacityPreservation} from './trip-capacity-preservation.js';
export interface Coordination {id:string;recipientId:string;choiceVersion:number;outcome:'FOLLOW_UP'|'AWAITING_RESPONSE'|'CONFIRMED_ACCEPT'|'AFTERCARE_REFERRED';note:string;reference:string;actor:string;at:string}
export interface Checkpoint {id:string;key:'resources'|'notice'|'execution';state:'OPEN'|'VERIFIED';note:string;reference:string;actor:string;at:string}
export interface PreflightReport {id:string;token:string;outcome:'BLOCKED'|'CHECKS_COMPLETE';blockers:{key:string;label:string}[];actor:string;at:string;note:string;workflowVersion:number;executionEnabled:false;basis:{sourceRevision:string;audienceDigest:string;linkedDigest:string|null;proposedCapacity:number;impact:ReadinessContext['impact'];coordinationIds:string[];checkpointIds:string[];choices:{recipientId:string;version:number;choice:string|null}[]}}
export interface ReadinessContext {fresh:boolean;audienceDigest:string;linkedDigest?:string;trip?:Trip;routes:Route[];stations:Station[];impact:ReturnType<typeof impactSnapshot>|null;capacityPreservation?:CapacityPreservation}
const checkpointLabels={resources:'车辆、司机与资源核对记录',notice:'乘客及客货通知准备记录',execution:'执行步骤与失败恢复方案'};
function stable(v:any):any {return Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;}
function reference(v:unknown){if(typeof v!=='string'||v.trim().length>120||/[\x00-\x1f\x7f]/.test(v))throw new BadRequestException('请填写120字以内的核对依据编号，不录入个人资料');return v.trim();}
export function preflight(w:Workflow,c:ReadinessContext){
 const blockers:{key:string;label:string}[]=[],add=(key:string,label:string)=>blockers.push({key,label}),fresh=c.fresh&&w.audienceDigest===c.audienceDigest;
 if(w.status!=='COLLECTING')add('workflow','当前流程尚未通过审核或已关闭');
 if(!fresh)add('baseline','班次、影响或订单乘客清单已变化，需重新拟稿审批');
 for(const r of w.recipients){
  if(Date.parse(r.until)<=Date.now())add('deadline:'+r.id,r.orderNo+' '+r.label+'已到登记截止，须另行协调');
  if(r.choice!=='ACCEPT')add('choice:'+r.id,r.orderNo+' '+r.label+(r.choice==='REFUND_REQUEST'?'希望退票，售后尚未形成可执行结果':r.choice==='CONTACT'?'仍需协调':'尚未明确同意'));
  if(!r.canAccept)add('interval:'+r.id,r.orderNo+' '+r.label+'原乘车区间不再适用');
  const record=w.coordination?.filter(x=>x.recipientId===r.id).at(-1);
  if(!record||record.outcome!=='CONFIRMED_ACCEPT'||record.choiceVersion!==r.choiceVersion)add('coordination:'+r.id,r.orderNo+' '+r.label+'缺少与当前意向一致的协调确认记录');
 }
 const impact=c.impact,proposal=w.plan.preview.proposal,route=c.routes.find(r=>r.id===proposal.routeId);
 if(!impact)add('impact','当前影响数据不可读取');
 else{
  for(const x of impact.checks){if(x.count===null)add('unknown:'+x.key,x.label+'尚未接入，不能按零影响放行');else if(['tickets','checkins','releases','refunds','corrections','dispatch','freight'].includes(x.key)&&x.count>0&&!(c.capacityPreservation?.safe&&['tickets','refunds','releases','corrections','checkins','dispatch'].includes(x.key)))add('linked:'+x.key,x.label+'存在，须补齐逐项权威核对及执行衔接');}
  if(!impact.segments)add('inventory','当前分段库存未知');
  else if(impact.segments.some(s=>s.occupied>proposal.capacity))add('capacity','拟容量低于当前有效占座');
 }
 if(c.capacityPreservation)blockers.push(...c.capacityPreservation.blockers.map(b=>({key:'preserve:'+b.key,label:b.label})));
 if(!route||route.id!==w.plan.preview.before.route.id||JSON.stringify(route.stationIds)!==JSON.stringify(w.plan.preview.before.route.stationIds))add('route','换线或站序变化的库存/票价迁移尚未接通');
 if(!proposal.enabled)add('disabled','拟停售方案仍需停运及存量订单专项处理');
 if(!route?.enabled||route.stationIds.some(id=>!c.stations.find(s=>s.id===id)?.enabled))add('availability','目标线路或站点当前不可用');
 const times=proposal.stopTimes;if(!times?.length||Date.parse(times[0].departureAt)<=Date.now())add('departure','拟班次已到发车时间或时刻缺失');
 const checkpoints=Object.entries(checkpointLabels).map(([key,label])=>{const latest=w.checkpoints?.filter(x=>x.key===key).at(-1);if(latest?.state!=='VERIFIED')add('manual:'+key,label+'未登记核对依据');return {key,label,latest:latest??null};});
 const {capturedAt,...impactBasis}=impact||{};
 const token=digest(stable({planId:w.id,planPreview:w.plan.preview.previewToken,status:w.status,audience:c.audienceDigest,linked:c.linkedDigest??null,preservation:c.capacityPreservation??null,trip:c.trip??null,routes:c.routes.filter(r=>r.id===proposal.routeId||r.id===c.trip?.routeId),stations:c.stations.filter(s=>route?.stationIds.includes(s.id)||w.plan.preview.before.route.stationIds.includes(s.id)),impact:impactBasis,recipients:w.recipients,coordination:w.coordination||[],checkpoints:w.checkpoints||[],blockers}));
 return {token,blockers,checkpoints,outcome:blockers.length?'BLOCKED' as const:'CHECKS_COMPLETE' as const,executionEnabled:false as const,capturedAt:new Date().toISOString(),fresh,notice:'复核仅记录当前检查结果，不锁定后续交易，也不是执行许可。人工依据不会清除未知业务、售后或库存阻塞。'};
}
function independent(w:Workflow,p:Principal){const latestCoord=w.recipients.map(r=>w.coordination?.filter(x=>x.recipientId===r.id).at(-1)).filter(Boolean);const latestChecks=Object.keys(checkpointLabels).map(k=>w.checkpoints?.filter(x=>x.key===k).at(-1)).filter(Boolean);return w.createdBy!==p.identity.id&&![...latestCoord,...latestChecks].some(x=>x!.actor===p.identity.id);}
export function readinessView(w:Workflow,p:Principal,c:ReadinessContext){const s=scope(p);if(s.user)throw new ForbiddenException('执行前复核仅限业务人员');const current=preflight(w,c),active=w.status==='COLLECTING';return {current,coordination:(w.coordination||[]).map(x=>({...x,stale:!current.fresh||w.recipients.find(r=>r.id===x.recipientId)?.choiceVersion!==x.choiceVersion})),reports:(w.preflightReports||[]).slice(-20).reverse().map(r=>({...r,stale:r.token!==current.token})),canCoordinate:s.coordinate&&active,canCheckpoint:(s.submit||s.review)&&active,canRecordReview:s.review&&active&&independent(w,p)};}
export function readinessMutation(w:Workflow,p:Principal,action:string,input:unknown,c:ReadinessContext){
 const s=scope(p),d=requestInput(input);if(s.user||action==='COORDINATE'&&!s.coordinate||action==='CHECKPOINT'&&!(s.submit||s.review)||action==='PREFLIGHT_RECORD'&&!s.review)throw new ForbiddenException('无该处理权限');
 const prior=replay(w,p,d,action);if(prior.old)return w;
 if(w.status!=='COLLECTING')throw new ConflictException('仅可处理已审核、未撤回的调整');
 if(d.version!==w.version)throw new ConflictException('记录已更新，请刷新核对');
 const message=note(d.note),at=new Date().toISOString(),actor=p.identity.id;
 if(action==='COORDINATE'){
  const r=w.recipients.find(r=>r.id===d.recipientId);if(!r)throw new NotFoundException('本流程无此乘客');
  if(d.choiceVersion!==r.choiceVersion)throw new ConflictException('乘客意向已变化，请重新核对');
  if(!['FOLLOW_UP','AWAITING_RESPONSE','CONFIRMED_ACCEPT','AFTERCARE_REFERRED'].includes(String(d.outcome)))throw new BadRequestException('请选择有效协调结果');
  const ref=reference(d.reference);
  if(d.outcome==='CONFIRMED_ACCEPT'&&(r.choice!=='ACCEPT'||!r.canAccept||!c.fresh||c.audienceDigest!==w.audienceDigest||Date.parse(r.until)<=Date.now()))throw new ConflictException('必须由订票账号明确同意当前有效方案，工作人员不能代确认');
  if(d.outcome==='CONFIRMED_ACCEPT'&&!ref)throw new BadRequestException('确认记录须填写核对依据');
  if(d.outcome==='AFTERCARE_REFERRED'&&(r.choice!=='REFUND_REQUEST'||!ref))throw new BadRequestException('仅可为希望退票的乘客登记售后转交及编号');
  (w.coordination??=[]).push({id:randomUUID(),recipientId:r.id,choiceVersion:r.choiceVersion,outcome:d.outcome as Coordination['outcome'],note:message,reference:ref,actor,at});
 }else if(action==='CHECKPOINT'){
  if(!Object.hasOwn(checkpointLabels,String(d.key))||!['OPEN','VERIFIED'].includes(String(d.state)))throw new BadRequestException('核对项目或状态无效');const ref=reference(d.reference);
  if(d.state==='VERIFIED'&&!ref)throw new BadRequestException('已核对项目须填写依据编号');
  (w.checkpoints??=[]).push({id:randomUUID(),key:d.key as Checkpoint['key'],state:d.state as Checkpoint['state'],note:message,reference:ref,actor,at});
 }else if(action==='PREFLIGHT_RECORD'){
  if(!independent(w,p))throw new ForbiddenException('复核人须独立于提交人和当前协调/核对记录人');
  const current=preflight(w,c);if(d.token!==current.token)throw new ConflictException('复核快照已变化，请重新检查');
  (w.preflightReports??=[]).push({id:randomUUID(),token:current.token,outcome:current.outcome,blockers:current.blockers,actor,at,note:message,workflowVersion:w.version+1,executionEnabled:false,basis:{sourceRevision:w.plan.preview.sourceRevision,audienceDigest:c.audienceDigest,linkedDigest:c.linkedDigest??null,proposedCapacity:w.plan.preview.proposal.capacity,impact:structuredClone(c.impact),coordinationIds:w.recipients.map(r=>w.coordination?.filter(x=>x.recipientId===r.id).at(-1)?.id).filter((x):x is string=>!!x),checkpointIds:current.checkpoints.map(x=>x.latest?.id).filter((x):x is string=>!!x),choices:w.recipients.map(r=>({recipientId:r.id,version:r.choiceVersion,choice:r.choice}))}});
 }else throw new BadRequestException('不支持的复核操作');
 w.version++;w.events.push({actor,action,at,note:message});w.requests.push(prior.entry);return w;
}
