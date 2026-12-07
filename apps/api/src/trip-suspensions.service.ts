import { reportWorkerFailure } from './worker-observation.js';
import {ticketNotice} from './ticket-notices.js';
import {BadRequestException,ConflictException,ForbiddenException,Inject,Injectable,NotFoundException,type OnModuleDestroy,type OnModuleInit} from '@nestjs/common';
import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {AuthService,demoEnabled} from './auth.service.js';
import type {Principal,Identity} from './access.js';
import {CatalogService,type Trip,type Route} from './catalog.service.js';
import type {BusOrder} from './bus-orders.service.js';
import type {BusTicket} from './bus-tickets.js';
import {BusPaymentsService} from './bus-payments.service.js';
import {BusRefundsService} from './bus-refunds.service.js';
import {TicketCorrectionsService} from './ticket-corrections.service.js';
import {LocalRefundGateway,type RefundIntent} from './refund-gateway.js';
import {seedTicketFunding,newestPaymentSources,allocateTicketRefund,commitMoneyRefund} from './ticket-money.js';

interface Stop {tripId:string;routeName:string;reason:string;at:string;actorId:string;requestKey:string;payloadHash:string;tripVersion:number;orderCount:number}
interface TicketWork {ticketId:string;amountFen:number;intents:RefundIntent[]}
interface Work {orderId:string;orderNo:string;tripId:string;state:'WAITING'|'READY'|'PROCESSING'|'SUCCEEDED'|'CLOSED'|'REVIEW';version:number;amountFen:number;tickets:TicketWork[];message:string;executedBy?:string;updatedAt:string}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function obj(v:unknown){if(!v||typeof v!=='object'||Array.isArray(v))throw new BadRequestException('请提交有效表单');return v as Record<string,unknown>;}
function str(v:unknown,label:string,max=200){if(typeof v!=='string'||!v.trim()||v.trim().length>max||/[\u0000-\u001f\u007f]/.test(v))throw new BadRequestException(label+'填写无效');return v.trim();}
function requestKey(v:unknown){const s=str(v,'请求标识',80);if(!/^[a-zA-Z0-9_-]{16,80}$/.test(s))throw new BadRequestException('请求标识无效');return s;}

@Injectable()
export class TripSuspensionsService implements OnModuleInit,OnModuleDestroy {
 private timer?:ReturnType<typeof setInterval>;private running?:Promise<void>;private stopped=false;private cursor=0;
 constructor(@Inject(CatalogService)private readonly catalog:CatalogService,@Inject(AuthService)private readonly auth:AuthService,
  @Inject(BusPaymentsService)private readonly payments:BusPaymentsService,@Inject(BusRefundsService)private readonly ordinary:BusRefundsService,
  @Inject(TicketCorrectionsService)private readonly corrections:TicketCorrectionsService,@Inject(LocalRefundGateway)private readonly gateway:LocalRefundGateway){}
 private identity(p:Principal){const u=this.auth.demoUsers.get(p.identity.id);if(!demoEnabled()||!p.demo||!u?.enabled||!u.roles.includes(p.role))throw new ForbiddenException('停运处理仅供有效本地演示身份使用');return u;}
 private confirmable(p:Principal,u:Identity){return p.role==='ADMIN'&&u.permissions.some(x=>['admin.catalog','admin.dispatch'].includes(x));}
 private staff(p:Principal,u:Identity){return p.role==='ADMIN'&&u.permissions.some(x=>['admin.catalog','admin.dispatch','admin.support','admin.refunds.execute'].includes(x));}
 private manager(p:Principal){const u=this.identity(p);if(!this.confirmable(p,u))throw new ForbiddenException('需要运营或调度停运确认权限');return u;}
 private finance(p:Principal){const u=this.identity(p);if(p.role!=='ADMIN'||!u.permissions.includes('admin.refunds.execute'))throw new ForbiddenException('需要财务退款权限');return u;}
 private trip(db:DatabaseSync,id:string):Trip {const r=db.prepare("SELECT body FROM catalog_items WHERE kind='trips' AND id=?").get(id);if(!r)throw new NotFoundException('班次不存在');return JSON.parse(String(r.body));}
 private order(db:DatabaseSync,id:string):BusOrder {const r=db.prepare('SELECT body FROM bus_orders WHERE id=?').get(id);if(!r)throw new NotFoundException('订单不存在');return JSON.parse(String(r.body));}
 private read(db:DatabaseSync,id:string):Work {const r=db.prepare('SELECT body FROM suspension_orders WHERE order_id=?').get(id);if(!r)throw new NotFoundException('停运处理记录不存在');return JSON.parse(String(r.body));}
 private view(w:Work){return {...w,tickets:w.tickets.map(t=>({ticketId:t.ticketId,amountFen:t.amountFen}))};}
 private audit(db:DatabaseSync,tripId:string,actor:string,action:string,data:unknown){db.prepare('INSERT INTO suspension_events(trip_id,actor_id,action,body,created_at) VALUES(?,?,?,?,?)').run(tripId,actor,action,JSON.stringify(data),new Date().toISOString());}
 private save(db:DatabaseSync,w:Work,actor:string,action:string){if(action==='REFUND_SUCCEEDED')ticketNotice(db,w.orderId,'suspension-refund:'+w.orderId,'停运退款已确认','原路退款已完成，原核销记录保留，票券已终止使用');w.version++;w.updatedAt=new Date().toISOString();db.prepare('UPDATE suspension_orders SET body=? WHERE order_id=?').run(JSON.stringify(w),w.orderId);this.audit(db,w.tripId,actor,action,{orderId:w.orderId,state:w.state,amountFen:w.amountFen});}
 private readable(db:DatabaseSync,p:Principal,id:string){const u=this.identity(p);if(this.staff(p,u))return;const row=db.prepare('SELECT owner_id FROM suspension_orders WHERE order_id=?').get(id);if(p.role!=='USER'||!u.permissions.includes('own.orders')||row?.owner_id!==u.id)throw new NotFoundException('停运处理记录不存在或无权查看');}
 private affected(db:DatabaseSync,tripId:string,fromId?:string,toId?:string){
  const trip=this.trip(db,tripId),route=JSON.parse(String(db.prepare("SELECT body FROM catalog_items WHERE kind='routes' AND id=?").get(trip.routeId)!.body)) as Route;
  const from=fromId?route.stationIds.indexOf(fromId):0,to=toId?route.stationIds.indexOf(toId):route.stationIds.length-1;
  if(from<0||to<=from)throw new BadRequestException('请选择班次内有效的受影响区间');
  const rows=db.prepare("SELECT id,owner_id,body FROM bus_orders WHERE json_extract(body,'$.selection.tripId')=? ORDER BY rowid").all(tripId).filter(r=>{const o=JSON.parse(String(r.body)) as BusOrder;return route.stationIds.indexOf(o.selection.from.id)<to&&route.stationIds.indexOf(o.selection.to.id)>from;});
  return {trip,route,rows};
 }
 private snapshot(db:DatabaseSync,tripId:string){const {trip,route,rows}=this.affected(db,tripId);const orders=rows.map(r=>{const o=JSON.parse(String(r.body)) as BusOrder;return {orderId:o.id,orderNo:o.orderNo,status:o.status,passengers:o.passengers.length,checked:Number(db.prepare('SELECT COUNT(*) n FROM bus_checkins c JOIN bus_tickets t ON t.id=c.ticket_id WHERE t.order_id=?').get(o.id)!.n),alreadyRefunded:Number(db.prepare('SELECT COUNT(*) n FROM bus_ticket_releases WHERE order_id=?').get(o.id)!.n)};});return {tripId,tripVersion:trip.version,routeName:route.name,departureAt:trip.departureAt,orders,previewToken:hash({trip,orders,assignment:db.prepare('SELECT body FROM dispatch_plans WHERE trip_id=?').get(tripId),refunds:rows.map(r=>db.prepare('SELECT body FROM bus_refunds WHERE order_id=?').all(r.id)),corrections:rows.map(r=>db.prepare('SELECT body FROM ticket_corrections WHERE order_id=?').all(r.id))})};}
 preview(p:Principal,tripId:string){this.manager(p);return this.catalog.transaction(db=>this.snapshot(db,tripId));}
 board(p:Principal){const u=this.identity(p),staff=this.staff(p,u),own=p.role==='USER'&&u.permissions.includes('own.orders'),assigned=(p.role==='DRIVER'&&u.permissions.includes('driver.tasks')&&!!u.driverId)||(p.role==='MERCHANT'&&u.permissions.includes('merchant.dispatch')&&u.merchantApproved===true&&!!u.merchantId);if(!staff&&!own&&!assigned)throw new ForbiddenException('无停运查看权限');return this.catalog.transaction(db=>{
  const items=(staff?db.prepare('SELECT body FROM suspension_orders ORDER BY rowid DESC').all():own?db.prepare('SELECT body FROM suspension_orders WHERE owner_id=? ORDER BY rowid DESC').all(u.id):[]).map(r=>this.view(JSON.parse(String(r.body))));
  const visibleTrip=(id:string)=>staff||items.some(w=>w.tripId===id)||(assigned&&!!db.prepare(`SELECT 1 FROM dispatch_plans WHERE trip_id=? AND ${p.role==='DRIVER'?'driver_id':'merchant_id'}=?`).get(id,p.role==='DRIVER'?u.driverId||'':u.merchantId||''));
  const stops=db.prepare('SELECT body FROM trip_suspensions ORDER BY rowid DESC').all().map(r=>JSON.parse(String(r.body)) as Stop).filter(s=>visibleTrip(s.tripId)).map(({actorId,requestKey,payloadHash,...s})=>s);
  const trips=this.confirmable(p,u)?db.prepare("SELECT body FROM catalog_items WHERE kind='trips' ORDER BY rowid DESC").all().map(r=>{const t=JSON.parse(String(r.body)) as Trip;const route=db.prepare("SELECT body FROM catalog_items WHERE id=?").get(t.routeId);return {id:t.id,version:t.version,departureAt:t.departureAt,routeName:route?JSON.parse(String(route.body)).name:'',stops:t.stopTimes||[],suspended:stops.some(s=>s.tripId===t.id)};}):[];
  const canContact=p.role==='ADMIN'&&(this.confirmable(p,u)||u.permissions.includes('admin.support'));
  return {actorId:u.id,canConfirm:this.confirmable(p,u),canExecute:p.role==='ADMIN'&&u.permissions.includes('admin.refunds.execute'),canContact,items,stops,trips,
   contacts:canContact?db.prepare('SELECT body FROM suspension_contacts ORDER BY rowid DESC').all().map(r=>JSON.parse(String(r.body))):[],
   incidents:staff?db.prepare('SELECT body FROM trip_incidents ORDER BY rowid DESC').all().map(r=>JSON.parse(String(r.body))):[],mode:'LOCAL_SIMULATION',notice:'本地停运处理；联系待办不代表消息已发送，模拟退款不扣退真实资金'};
 });}
 confirm(p:Principal,tripId:string,value:unknown){const u=this.manager(p),d=obj(value),reason=str(d.reason,'停运原因'),key=requestKey(d.requestKey),payloadHash=hash({reason,previewToken:d.previewToken});return this.catalog.transaction(db=>{
  const old=db.prepare('SELECT body FROM trip_suspensions WHERE trip_id=?').get(tripId);if(old){const s=JSON.parse(String(old.body)) as Stop;if(s.actorId!==u.id||s.requestKey!==key||s.payloadHash!==payloadHash)throw new ConflictException('班次已经停运，请查询原处理记录');return {tripId,replayed:true};}
  const snapshot=this.snapshot(db,tripId);if(snapshot.previewToken!==d.previewToken)throw new ConflictException('受影响清单或资金状态已变化，请重新预览');
  if(!Number.isFinite(Date.parse(snapshot.departureAt))||Date.now()>=Date.parse(snapshot.departureAt))throw new ConflictException('已到始发时刻，请登记运行中异常并转客服');
  const {trip,rows}=this.affected(db,tripId),at=new Date().toISOString(),stop:Stop={tripId,routeName:snapshot.routeName,reason,at,actorId:u.id,requestKey:key,payloadHash,tripVersion:trip.version,orderCount:rows.length};
  db.prepare('INSERT INTO trip_suspensions VALUES(?,?)').run(tripId,JSON.stringify(stop));
  trip.enabled=false;trip.version++;trip.updatedAt=at;db.prepare('UPDATE catalog_items SET body=? WHERE id=?').run(JSON.stringify(trip),tripId);
  for(const row of rows){const o=JSON.parse(String(row.body)) as BusOrder;
   for(const rr of db.prepare('SELECT id,body FROM bus_refunds WHERE order_id=?').all(o.id)){const refund=JSON.parse(String(rr.body));refund.tripSuspended=true;db.prepare('UPDATE bus_refunds SET body=? WHERE id=?').run(JSON.stringify(refund),rr.id);}
   const w:Work={orderId:o.id,orderNo:o.orderNo,tripId,state:'WAITING',version:1,amountFen:0,tickets:[],message:'正在核对原付款及售后结果',updatedAt:at};
   db.prepare('INSERT INTO suspension_orders VALUES(?,?,?,?)').run(o.id,tripId,row.owner_id,JSON.stringify(w));
   db.prepare('INSERT INTO suspension_exclusions SELECT ticket_id,? FROM bus_ticket_releases WHERE order_id=?').run(tripId,o.id);
   this.contact(db,tripId,'ORDER',o.id,'订单 '+o.orderNo);
   ticketNotice(db,o.id,'suspended:'+tripId+':'+o.id,'班次已停运','请勿按原班次出行，公司正在核对退款及联系安排；请查看停运处理记录');
   db.prepare('INSERT INTO bus_order_events(order_id,actor_id,action,created_at) VALUES(?,?,?,?)').run(o.id,u.id,'TRIP_SUSPENDED',at);
  }
  const row=db.prepare('SELECT body FROM dispatch_plans WHERE trip_id=?').get(tripId);if(row){const plan=JSON.parse(String(row.body));plan.status='SUSPENDED';plan.suspendedAt=at;db.prepare('UPDATE dispatch_plans SET body=? WHERE trip_id=?').run(JSON.stringify(plan),tripId);this.contact(db,tripId,'DRIVER',plan.driver.id,'司机 '+plan.driver.name);this.contact(db,tripId,'MERCHANT',plan.merchantId,'承运商 '+plan.merchantName);}
  this.audit(db,tripId,u.id,'TRIP_SUSPENDED',{...stop,eventType:'BUS_TRIP_SUSPENDED',cargoIntegration:'PENDING_T32_T33'});return {tripId,replayed:false};
 });}
 private contact(db:DatabaseSync,tripId:string,kind:string,target:string,label:string){const id=hash({tripId,kind,target});db.prepare('INSERT OR IGNORE INTO suspension_contacts VALUES(?,?,?)').run(id,tripId,JSON.stringify({id,tripId,kind,target,label,state:'PENDING',version:1,note:''}));}
 contactResult(p:Principal,id:string,value:unknown){const u=this.identity(p);if(p.role!=='ADMIN'||!(this.confirmable(p,u)||u.permissions.includes('admin.support')))throw new ForbiddenException('需要客服或停运管理权限');const d=obj(value),note=str(d.note,'联系结果摘要');return this.catalog.transaction(db=>{const row=db.prepare('SELECT body FROM suspension_contacts WHERE id=?').get(id);if(!row)throw new NotFoundException('联系待办不存在');const c=JSON.parse(String(row.body));if(c.state==='DONE'&&c.actorId===u.id&&c.note===note)return c;if(c.version!==d.version)throw new ConflictException('联系记录已变化，请刷新');c.state='DONE';c.note=note;c.actorId=u.id;c.version++;c.updatedAt=new Date().toISOString();db.prepare('UPDATE suspension_contacts SET body=? WHERE id=?').run(JSON.stringify(c),id);this.audit(db,c.tripId,u.id,'CONTACT_RECORDED',{id});return c;});}
 incident(p:Principal,tripId:string,value:unknown){const u=this.manager(p),d=obj(value),reason=str(d.reason,'异常说明'),key=requestKey(d.requestKey),fromId=str(d.fromId,'起点',80),toId=str(d.toId,'终点',80),payloadHash=hash({tripId,reason,fromId,toId});return this.catalog.transaction(db=>{
  const old=db.prepare('SELECT body,payload_hash FROM trip_incidents WHERE actor_id=? AND request_key=?').get(u.id,key);if(old){if(old.payload_hash!==payloadHash)throw new ConflictException('请求标识重复用于不同内容');return JSON.parse(String(old.body));}
  const {rows}=this.affected(db,tripId,fromId,toId),r={id:randomUUID(),tripId,fromId,toId,reason,state:'CUSTOMER_SERVICE',createdAt:new Date().toISOString(),orderIds:rows.map(r=>String(r.id)),message:'异常已登记，待客服协调；未自动停运、退款或释放排班'};
  db.prepare('INSERT INTO trip_incidents VALUES(?,?,?,?,?)').run(r.id,u.id,key,payloadHash,JSON.stringify(r));for(const row of rows)this.contact(db,tripId,'INCIDENT_ORDER',r.id+':'+row.id,'异常订单 '+this.order(db,String(row.id)).orderNo);this.audit(db,tripId,u.id,'INCIDENT_REPORTED',{id:r.id,orderIds:r.orderIds});return r;
 });}
 async recover(p:Principal,id:string){this.catalog.transaction(db=>this.readable(db,p,id));await this.settle(id);return this.catalog.transaction(db=>{this.readable(db,p,id);return this.view(this.read(db,id));});}
 private async settle(id:string){
  let w=this.catalog.transaction(db=>this.read(db,id));if(['SUCCEEDED','CLOSED'].includes(w.state))return;
  try{
   if(w.state==='PROCESSING'){await this.refundResult(id);return;}
   await this.payments.settleSuspended(id);
   const related=this.catalog.transaction(db=>({corrections:db.prepare("SELECT id FROM ticket_corrections WHERE order_id=? AND json_extract(body,'$.money') IS NOT NULL").all(id),refunds:db.prepare("SELECT id FROM bus_refunds WHERE order_id=? AND json_extract(body,'$.state')='PROCESSING'").all(id)}));
   for(const r of related.corrections)await this.corrections.settleSuspended(String(r.id));
   for(const r of related.refunds)await this.ordinary.settleSuspended(String(r.id));
   this.catalog.transaction(db=>{w=this.read(db,id);if(['PROCESSING','SUCCEEDED','CLOSED'].includes(w.state))return;const o=this.order(db,id),before=JSON.stringify(w);
    if(o.paymentStatus==='CLOSED'&&o.inventoryStatus==='RELEASED'){w.state='CLOSED';w.message='已确认未付款并关单，库存已释放';}
    else if(o.status==='PAID'&&o.paymentStatus==='PAID'){
     const corrections=db.prepare('SELECT body FROM ticket_corrections WHERE order_id=?').all(id).map(r=>JSON.parse(String(r.body)));
     const refunds=db.prepare('SELECT body FROM bus_refunds WHERE order_id=?').all(id).map(r=>JSON.parse(String(r.body)));
     const unknown=corrections.some(c=>c.money&&!(c.money.kind==='PAYMENT'?['PAID','CLOSED'].includes(c.money.state):c.money.state==='SUCCEEDED'))||refunds.some(r=>['PROCESSING','REVIEW'].includes(r.state));
     if(unknown){w.state='WAITING';w.message='原补款或退款结果待核对，暂不重复退款';}
     else {
      for(const r of refunds.filter(r=>['PENDING','COORDINATION','APPROVED'].includes(r.state))){r.state='SUPERSEDED';r.version++;r.updatedAt=new Date().toISOString();r.reviewReason='班次停运，转停运全额退款';db.prepare('UPDATE bus_refunds SET body=? WHERE id=?').run(JSON.stringify(r),r.id);db.prepare('DELETE FROM refund_ticket_claims WHERE refund_id=?').run(r.id);db.prepare('INSERT INTO refund_events(refund_id,actor_id,action,body,created_at) VALUES(?,?,?,?,?)').run(r.id,'suspension-system','SUSPENSION_SUPERSEDED',JSON.stringify({version:r.version}),r.updatedAt);}
      const tickets=db.prepare('SELECT body FROM bus_tickets WHERE order_id=? AND id NOT IN (SELECT ticket_id FROM suspension_exclusions)').all(id).map(r=>JSON.parse(String(r.body)) as BusTicket);
      w.amountFen=0;w.tickets=tickets.map(t=>{seedTicketFunding(db,o,t);for(const c of corrections.filter(c=>c.ticketId===t.id&&c.money?.kind==='PAYMENT'&&c.money.state==='PAID')){const paid=db.prepare('SELECT amount_fen FROM payment_receipts WHERE payment_id=? AND order_id=?').get(c.money.payment.id,id);if(!paid)throw new ConflictException('补款收款回执缺失');db.prepare('INSERT OR IGNORE INTO ticket_funding VALUES(?,?,?)').run(t.id,c.money.payment.id,paid.amount_fen);}
       const paid=Number(db.prepare('SELECT COALESCE(SUM(amount_fen),0) n FROM ticket_funding WHERE ticket_id=?').get(t.id)!.n);
       const split=Number(db.prepare('SELECT COALESCE(SUM(a.amount_fen),0) n FROM ticket_money_refunds a JOIN refund_receipts r ON r.refund_id=a.id WHERE a.ticket_id=?').get(t.id)!.n);
       const legacy=refunds.filter(r=>r.state==='SUCCEEDED'&&!r.intents).reduce((n,r)=>n+r.lines.filter((l:{ticketId:string})=>l.ticketId===t.id).reduce((v:number,l:{refundFen:number})=>v+l.refundFen,0),0);
       const amountFen=paid-split-legacy;if(!Number.isSafeInteger(amountFen)||amountFen<0)throw new ConflictException('逐票资金不符');w.amountFen+=amountFen;return {ticketId:t.id,amountFen,intents:[]};});
      w.state='READY';w.message='资金已核对，待财务执行停运退款';
     }
    }else {w.state=o.status==='REVIEW'?'REVIEW':'WAITING';w.message='原订单付款或库存待核对，请查询原结果';}
    if(JSON.stringify(w)!==before)this.save(db,w,'suspension-system','MONEY_CHECKED');
   });
  }catch{this.catalog.transaction(db=>{const r=this.read(db,id);if(!['SUCCEEDED','CLOSED'].includes(r.state)){r.message='资金查询或提交未完成，请继续核对原结果';db.prepare('UPDATE suspension_orders SET body=? WHERE order_id=?').run(JSON.stringify(r),id);}});}
 }
 async execute(p:Principal,id:string,value:unknown){const u=this.finance(p),d=obj(value);this.catalog.transaction(db=>this.readable(db,p,id));
  this.catalog.transaction(db=>{const w=this.read(db,id);if(['PROCESSING','SUCCEEDED'].includes(w.state))return;if(w.version!==d.version)throw new ConflictException('处理状态已变化，请刷新');if(w.state!=='READY')throw new ConflictException('须先核对原资金结果');const o=this.order(db,id);
   for(const t of w.tickets){const ticket=JSON.parse(String(db.prepare('SELECT body FROM bus_tickets WHERE id=?').get(t.ticketId)!.body)) as BusTicket;t.intents=allocateTicketRefund(db,o,ticket,'ST'+hash({id,ticket:t.ticketId}).slice(0,20),t.amountFen,'SUSPENSION',newestPaymentSources(db,t.ticketId));
    if(!t.intents.length){const paid=db.prepare('SELECT * FROM payment_receipts WHERE payment_id=?').get(o.paymentId!);if(!paid)throw new ConflictException('原收款缺失');t.intents=[{id:'SZ'+hash({id,ticket:t.ticketId}),orderId:id,paymentId:o.paymentId!,paymentTransactionId:String(paid.transaction_id),amountFen:0,currency:'CNY',mode:'LOCAL_SIMULATION'}];}
   }
   w.state='PROCESSING';w.executedBy=u.id;w.message='停运退款处理中，待全部可信结果';this.save(db,w,u.id,'REFUND_EXECUTED');
  });await this.refundResult(id);return this.catalog.transaction(db=>this.view(this.read(db,id)));
 }
 private async refundResult(id:string){const initial=this.catalog.transaction(db=>this.read(db,id));if(initial.state!=='PROCESSING')return;try{
  for(const t of initial.tickets)for(const i of t.intents){let result=await this.gateway.query(i);if(this.stopped)return;if(result.state==='ABSENT')result=await this.gateway.ensure(i);if(!this.gateway.matches(i,result))throw new ConflictException('退款回执不匹配');if(result.state==='SUCCEEDED')this.catalog.transaction(db=>commitMoneyRefund(db,result));}
  this.catalog.transaction(db=>{const w=this.read(db,id);if(w.state!=='PROCESSING'||!w.tickets.every(t=>t.intents.every(i=>!!db.prepare('SELECT 1 FROM refund_receipts WHERE refund_id=?').get(i.id))))return;const at=new Date().toISOString();for(const t of w.tickets){db.prepare("INSERT INTO ticket_restrictions VALUES(?,'REFUNDED',?,?) ON CONFLICT(ticket_id) DO UPDATE SET kind='REFUNDED',actor_id=excluded.actor_id,updated_at=excluded.updated_at").run(t.ticketId,'suspension-system',at);db.prepare('INSERT OR IGNORE INTO bus_ticket_releases VALUES(?,?,?,?)').run(t.ticketId,id,'SUSPENSION:'+w.tripId,at);}w.state='SUCCEEDED';w.message='停运退款已确认完成，原检票记录保留';this.save(db,w,'suspension-system','REFUND_SUCCEEDED');});
 }catch{this.catalog.transaction(db=>{const w=this.read(db,id);if(w.state==='PROCESSING'){w.message='退款结果待核对，请查询原停运处理记录';db.prepare('UPDATE suspension_orders SET body=? WHERE order_id=?').run(JSON.stringify(w),id);}});}}
 async simulateSuccess(p:Principal,id:string){this.finance(p);const w=this.catalog.transaction(db=>this.read(db,id));if(!['PROCESSING','SUCCEEDED'].includes(w.state))throw new ConflictException('须先由财务执行退款');for(const t of w.tickets)for(const i of t.intents)await this.gateway.simulateSuccess(i);await this.refundResult(id);return this.catalog.transaction(db=>this.view(this.read(db,id)));}
  onModuleInit() {
    if (demoEnabled()&&process.env.SUSPENSION_WORKER_ENABLED!=='false'&&process.env.PAYMENT_WORKER_ENABLED!=='false') {
      this.timer = setInterval(() => {
        if (this.running) return;
        this.running = this.sweep()
          .catch(() => reportWorkerFailure('trip-suspensions'))
          .finally(() => { this.running = undefined; });
      }, 5000);
      this.timer.unref();
    }
  }
 async onModuleDestroy(){this.stopped=true;if(this.timer)clearInterval(this.timer);await this.running;}
 async sweep(){if(this.stopped)return;const rows=this.catalog.transaction(db=>{const q=db.prepare("SELECT rowid cursor,order_id FROM suspension_orders WHERE rowid>? AND json_extract(body,'$.state') NOT IN ('SUCCEEDED','CLOSED') ORDER BY rowid LIMIT 100");let r=q.all(this.cursor);if(!r.length){this.cursor=0;r=q.all(0);}return r;});for(const r of rows){if(this.stopped)break;await this.settle(String(r.order_id));this.cursor=Number(r.cursor);}}
}
