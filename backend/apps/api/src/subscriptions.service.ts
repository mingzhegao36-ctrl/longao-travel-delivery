import { reportWorkerFailure } from './worker-observation.js';
import {BadRequestException,ConflictException,ForbiddenException,Inject,Injectable,ServiceUnavailableException} from '@nestjs/common';
import type {OnModuleDestroy,OnModuleInit} from '@nestjs/common';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseService,type SqlExecutor} from './database.service.js';
import type {Principal} from './access.js';
import {subscriptionAppId,subscriptionKinds,subscriptionTemplates,subscriptionPayload,type SubscriptionEvent,type SubscriptionKind} from './subscription-templates.js';
import {WechatOpenApi,WechatOpenApiError} from './wechat-openapi.js';
type Row={id:string;owner_id:string;kind:SubscriptionKind;state:string;body:string;payload_hash:string};
@Injectable()
export class SubscriptionsService implements OnModuleInit,OnModuleDestroy{
 private timer?:ReturnType<typeof setInterval>;private running=false;private active?:Promise<void>;
 private client?:WechatOpenApi;
 constructor(@Inject(DatabaseService) private readonly db:DatabaseService){}
 private appid(){return process.env.WECHAT_APP_ID||'';}
 enabled(){return process.env.WECHAT_SUBSCRIPTIONS_ENABLED==='true'&&this.db.dialect==='mysql'&&this.appid()===(process.env.WECHAT_SUBSCRIPTION_APP_ID||subscriptionAppId);}
 private require(){if(!this.enabled())throw new ServiceUnavailableException('订阅通知尚未开放');}
 private owner(p:Principal){this.require();if(p.demo||!p.identity.enabled||p.role!=='USER'||!p.identity.roles.includes('USER')||!p.identity.permissions.includes('own.orders'))throw new ForbiddenException('请使用本人真实微信用户身份');return p.identity.id;}
 private async ownerLock(tx:SqlExecutor,owner:string){
  const user=(await tx.query<{openid:string;identity:unknown}>('SELECT openid,identity FROM auth_users WHERE appid=$1 AND id=$2 FOR UPDATE',[this.appid(),owner])).rows[0];
  let identity:any=user?.identity;try{if(typeof identity==='string')identity=JSON.parse(identity);}catch{identity=null;}
  if(!user||!identity?.enabled||!identity.roles?.includes('USER'))throw new ForbiddenException('通知接收账号不可用');return user;
 }
 catalog(){return {enabled:this.enabled(),sendingEnabled:this.enabled()&&process.env.WECHAT_SUBSCRIPTION_SEND==='true',templates:subscriptionKinds.map(kind=>({kind,id:subscriptionTemplates[kind].id,title:subscriptionTemplates[kind].title})),notice:'每次订阅由你主动选择；接口受理不代表已送达。'};}
 private requestedKinds(body:unknown): SubscriptionKind[] {
  if (body === undefined) return [...subscriptionKinds];
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'kinds')) {
   throw new BadRequestException('订阅场景无效');
  }
  const kinds = (body as { kinds?: unknown }).kinds;
  if (kinds === undefined) return [...subscriptionKinds];
  if (!Array.isArray(kinds) || !kinds.length || kinds.length > subscriptionKinds.length
    || new Set(kinds).size !== kinds.length || kinds.some(kind => !subscriptionKinds.includes(kind))) {
   throw new BadRequestException('订阅场景无效');
  }
  return kinds;
 }
 async prepare(p:Principal, body?:unknown){
  const owner=this.owner(p),requestId=randomUUID(),now=Date.now();
  const kinds = this.requestedKinds(body);
  return this.db.transaction(async tx=>{await this.ownerLock(tx,owner);
   const count=(await tx.query<{n:number}>('SELECT COUNT(*) AS n FROM cloud_subscription_consents WHERE appid=$1 AND owner_id=$2 AND created_ms>$3',[this.appid(),owner,now-600000])).rows[0];
   if(Number(count?.n)>=60)throw new BadRequestException('操作频繁，请稍后再试');
   for(const kind of kinds)await tx.query('INSERT INTO cloud_subscription_consents(appid,owner_id,request_id,kind,created_ms,expires_ms) VALUES($1,$2,$3,$4,$5,$6)',[this.appid(),owner,requestId,kind,now,now+600000]);
   return {requestId,expiresAt:now+600000,templates:this.catalog().templates.filter(template => kinds.includes(template.kind))};
  });
 }
 async consent(p:Principal,body:any){const owner=this.owner(p);
  if(!body||typeof body.requestId!=='string'||!/^[-a-f0-9]{36}$/.test(body.requestId)||!body.results||typeof body.results!=='object'||Array.isArray(body.results))throw new BadRequestException('订阅结果无效');
  return this.db.transaction(async tx=>{await this.ownerLock(tx,owner);
   const rows=(await tx.query<{kind:SubscriptionKind;result:string;expires_ms:number}>('SELECT kind,result,expires_ms FROM cloud_subscription_consents WHERE appid=$1 AND owner_id=$2 AND request_id=$3 FOR UPDATE',[this.appid(),owner,body.requestId])).rows;
   const kinds = rows.map(row => row.kind);
   if (!kinds.length || new Set(kinds).size !== kinds.length || kinds.some(kind => !subscriptionKinds.includes(kind))) {
    throw new BadRequestException('订阅请求不存在');
   }
   const ids: string[] = kinds.map(kind => subscriptionTemplates[kind].id);
   if (Object.keys(body.results).length !== ids.length || Object.keys(body.results).some(id => !ids.includes(id))
     || ids.some(id => !['accept', 'reject', 'ban', 'filter'].includes(body.results[id]))) {
    throw new BadRequestException('订阅模板或结果无效');
   }
   for(const row of rows){const result=body.results[subscriptionTemplates[row.kind].id];
    if(row.result!=='PENDING'){if(row.result!==result)throw new ConflictException('订阅结果已记录');continue;}
    if(Number(row.expires_ms)<Date.now())throw new BadRequestException('订阅请求已过期，请重新选择');
    await tx.query('UPDATE cloud_subscription_consents SET result=$1 WHERE appid=$2 AND owner_id=$3 AND request_id=$4 AND kind=$5',[result,this.appid(),owner,body.requestId,row.kind]);
   }return {recorded:true,notice:'已记录你的选择，实际发送仍由微信授权校验。'};
  });
 }
 async history(p:Principal){const owner=this.owner(p);const rows=(await this.db.query<{id:string;kind:SubscriptionKind;state:string;created_ms:number}>('SELECT id,kind,state,created_ms FROM cloud_subscription_outbox WHERE appid=$1 AND owner_id=$2 ORDER BY created_ms DESC,id DESC LIMIT 50',[this.appid(),owner])).rows;
  const labels:Record<string,string>={PENDING:'待处理',WAITING_AUTH:'等待订阅授权',SENDING:'发送处理中',API_ACCEPTED:'微信接口已受理',FAILED:'发送失败，需人工处理',UNKNOWN:'发送结果未明，请人工核实'};
  return {rows:rows.map(r=>({id:r.id,title:subscriptionTemplates[r.kind]?.title ?? '历史通知',state:r.state,statusText:labels[r.state]||'待核实',createdAt:new Date(Number(r.created_ms)).toISOString()}))};
 }
 // Internal producer boundary only. Call INSIDE the authoritative business transaction after verified completion.
 // No HTTP endpoint accepts event bodies, recipients, template IDs or money from clients.
 async enqueue(tx:SqlExecutor,event:SubscriptionEvent){this.require();const payload=subscriptionPayload(event);
  if(!/^[A-Za-z0-9_-]{1,100}$/.test(event.eventId))throw new BadRequestException('通知事件标识无效');
  await this.ownerLock(tx,event.ownerId);
  const hash=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const previous=(await tx.query<Row>('SELECT id,payload_hash FROM cloud_subscription_outbox WHERE appid=$1 AND owner_id=$2 AND kind=$3 AND event_id=$4',[this.appid(),event.ownerId,event.kind,event.eventId])).rows[0];
  if(previous){if(previous.payload_hash!==hash)throw new ConflictException('通知事件内容冲突');return {id:previous.id};}
  const id=randomUUID(),now=Date.now();await tx.query('INSERT INTO cloud_subscription_outbox(appid,id,owner_id,kind,event_id,payload_hash,state,body,created_ms,updated_ms) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)',[this.appid(),id,event.ownerId,event.kind,event.eventId,hash,'PENDING',JSON.stringify(payload),now]);return {id};
 }
 private api(){return this.client??=new WechatOpenApi({appid:this.appid(),secret:process.env.WECHAT_APP_SECRET||''});}
 async dispatch(id:string){this.require();if(process.env.WECHAT_SUBSCRIPTION_SEND!=='true')return {status:'DISABLED'};
  // Validate installed template layout before consuming consent or attempting any POST.
  const installed=await this.api().templates();
  for(const kind of subscriptionKinds){const expected=subscriptionTemplates[kind],actual=installed.find(t=>t.id===expected.id);if(!actual||actual.type!==2||JSON.stringify(actual.keywords)!==JSON.stringify(Object.entries(expected.labels).map(([key,label])=>({label,key}))))throw new ServiceUnavailableException('微信模板字段与配置不一致');}
  const claimed=await this.db.transaction(async tx=>{
   // Every mutation takes the account lock first to avoid consent/outbox deadlock order inversions.
   const found=(await tx.query<Row>('SELECT id,owner_id FROM cloud_subscription_outbox WHERE appid=$1 AND id=$2',[this.appid(),id])).rows[0];if(!found)return null;
   const user=await this.ownerLock(tx,found.owner_id);
   const row=(await tx.query<Row>('SELECT id,owner_id,kind,state,body,payload_hash FROM cloud_subscription_outbox WHERE appid=$1 AND id=$2 FOR UPDATE',[this.appid(),id])).rows[0];
   if (!row || !subscriptionKinds.includes(row.kind) || !['PENDING', 'WAITING_AUTH'].includes(row.state)) return null;
   const allowed=(process.env.WECHAT_SUBSCRIPTION_TEST_OWNERS||'').split(',').map(x=>x.trim());
   if(process.env.WECHAT_SUBSCRIPTION_STAGE!=='formal'&&!allowed.includes(row.owner_id))return null;
   const consent=(await tx.query<{request_id:string}>('SELECT request_id FROM cloud_subscription_consents WHERE appid=$1 AND owner_id=$2 AND kind=$3 AND result=\'accept\' AND consumed_by IS NULL ORDER BY created_ms,request_id LIMIT 1 FOR UPDATE',[this.appid(),row.owner_id,row.kind])).rows[0];
   if(!consent){await tx.query('UPDATE cloud_subscription_outbox SET state=\'WAITING_AUTH\',updated_ms=$1 WHERE appid=$2 AND id=$3',[Date.now(),this.appid(),id]);return null;}
   await tx.query('UPDATE cloud_subscription_consents SET consumed_by=$1 WHERE appid=$2 AND owner_id=$3 AND request_id=$4 AND kind=$5',[id,this.appid(),row.owner_id,consent.request_id,row.kind]);
   await tx.query('UPDATE cloud_subscription_outbox SET state=\'SENDING\',updated_ms=$1 WHERE appid=$2 AND id=$3',[Date.now(),this.appid(),id]);
   return {openid:user.openid,payload:JSON.parse(row.body)};
  });
  if(!claimed)return {status:'NOT_CLAIMED'};
  let state='API_ACCEPTED',error:string|null=null;
  try{await this.api().sendSubscription({...claimed.payload,touser:claimed.openid,miniprogram_state:process.env.WECHAT_SUBSCRIPTION_STAGE==='formal'?'formal':'trial'});}
  catch(e){const known=e instanceof WechatOpenApiError;state=known&&(e.stage!=='SEND'||e.category==='WECHAT')?'FAILED':'UNKNOWN';error=known?`${e.stage}/${e.category}/${e.code??''}`:'UNCLASSIFIED';}
  await this.db.query('UPDATE cloud_subscription_outbox SET state=$1,error_code=$2,updated_ms=$3 WHERE appid=$4 AND id=$5 AND state=\'SENDING\'',[state,error,Date.now(),this.appid(),id]);
  return {status:state};
 }
 async tick(){if(!this.enabled()||this.running||process.env.WECHAT_SUBSCRIPTION_SEND!=='true')return;this.running=true;
  try{await this.db.query('UPDATE cloud_subscription_outbox SET state=\'UNKNOWN\',error_code=\'INTERRUPTED\',updated_ms=$1 WHERE appid=$2 AND state=\'SENDING\' AND updated_ms<$3',[Date.now(),this.appid(),Date.now()-120000]);
   const rows=(await this.db.query<{id:string}>('SELECT o.id FROM cloud_subscription_outbox o WHERE o.appid=$1 AND (o.state=\'PENDING\' OR (o.state=\'WAITING_AUTH\' AND EXISTS (SELECT 1 FROM cloud_subscription_consents c WHERE c.appid=o.appid AND c.owner_id=o.owner_id AND c.kind=o.kind AND c.result=\'accept\' AND c.consumed_by IS NULL))) ORDER BY o.created_ms,o.id LIMIT 20',[this.appid()])).rows;
   for(const row of rows){try{await this.dispatch(row.id);}catch{/* Keep durable pending/unknown state. Never expose upstream credentials. */}}
  }finally{this.running=false;}
 }
  onModuleInit() {
    if (this.enabled()&&process.env.WECHAT_SUBSCRIPTION_SEND==='true') {
      this.timer = setInterval(() => {
        if (this.running) return;
        this.active = this.tick()
          .catch(() => reportWorkerFailure('subscriptions'));
      }, 30000);
      this.timer.unref();
    }
  }
 async onModuleDestroy(){if(this.timer)clearInterval(this.timer);await this.active;}
}
