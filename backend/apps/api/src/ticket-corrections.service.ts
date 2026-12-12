import { reportWorkerFailure } from './worker-observation.js';
import {ticketNotice} from './ticket-notices.js';
import { tripSuspended, requireRunningTrip } from './trip-suspension.js';
import {BadRequestException,ConflictException,ForbiddenException,Inject,Injectable,NotFoundException} from '@nestjs/common';
import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {CatalogService,type Trip} from './catalog.service.js';
import {AuthService,demoEnabled} from './auth.service.js';
import type {Principal} from './access.js';
import type {BusOrder} from './bus-orders.service.js';
import {canDisplayTickets,eligibleCompanion,type BusTicket} from './bus-tickets.js';
import {normalizePassenger,maskedTraveller,type Traveller} from './travellers.service.js';
import {passengerFare} from './bus-pricing.js';
import {holdTicket} from './ticket-restrictions.js';
import {LocalPaymentGateway,type PaymentIntent,type GatewayResult} from './payment-gateway.js';
import {LocalRefundGateway,type RefundIntent} from './refund-gateway.js';
import {supplementOutcome,paymentMatches} from './correction-money-policy.js';
import {seedTicketFunding,pendingTicketMoney,allocateTicketRefund,newestPaymentSources,commitMoneyRefund} from './ticket-money.js';

type State='PENDING'|'VERIFICATION_REQUIRED'|'COORDINATION'|'PRICE_DIFFERENCE'|'AWAITING_PAYMENT'|'MANUAL'|'APPLIED';
interface Money {kind:'PAYMENT'|'REFUND';state:'PENDING'|'UNPAID'|'PAID'|'CLOSED'|'REVIEW'|'SUCCEEDED';approvedAt:string;amountFen:number;payment?:PaymentIntent;refunds?:RefundIntent[];error?:string;paidAt?:string}
interface Correction {
 id:string;orderId:string;ticketId:string;ownerId:string;version:number;ticketVersion:number;state:State;
 before:Traveller;proposed:Traveller;reason:string;differenceFen:number;newFareFen:number;deadline:string;
 createdAt:string;updatedAt:string;reviewedBy?:string;evidenceSummary?:string;reviewReason?:string;samePerson?:boolean;appliedAt?:string;
 money?:Money;manualReason?:string;
}
function obj(v:unknown){if(!v||typeof v!=='object'||Array.isArray(v))throw new BadRequestException('表单无效');return v as Record<string,unknown>;}
function str(v:unknown,label:string,max=200){if(typeof v!=='string'||!v.trim()||v.trim().length>max||/[\u0000-\u001f\u007f]/.test(v))throw new BadRequestException(label+'无效');return v.trim();}
function key(v:unknown){const k=str(v,'请求标识',80);if(!/^[A-Za-z0-9_-]{16,80}$/.test(k))throw new BadRequestException('请求标识无效');return k;}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
@Injectable()
export class TicketCorrectionsService {
 private timer?:ReturnType<typeof setInterval>;private running?:Promise<void>;private stopped=false;private cursor=0;
 constructor(@Inject(CatalogService) private readonly catalog:CatalogService,@Inject(AuthService) private readonly auth:AuthService,@Inject(LocalPaymentGateway) private readonly payments:LocalPaymentGateway=new LocalPaymentGateway(catalog),@Inject(LocalRefundGateway) private readonly refunds:LocalRefundGateway=new LocalRefundGateway(catalog)){}
 private identity(p:Principal){const u=this.auth.demoUsers.get(p.identity.id);if(!demoEnabled()||!p.demo||!u?.enabled||!u.roles.includes(p.role))throw new ForbiddenException('纠错仅供有效本地演示身份使用');return u;}
 private actor(p:Principal,review=false){const u=this.identity(p);if(review ? p.role!=='ADMIN'||!u.permissions.includes('admin.support') : p.role!=='USER'||!u.permissions.includes('own.support'))throw new ForbiddenException(review?'需要线上客服权限':'请以用户身份申请本人订单纠错');return u.id;}
 private readable(p:Principal,r:Correction){if(p.role==='USER'){if(this.actor(p)!==r.ownerId)throw new NotFoundException('纠错申请不存在');}else {const u=this.identity(p);if(p.role!=='ADMIN'||!u.permissions.some(x=>['admin.support','admin.refunds.execute'].includes(x)))throw new ForbiddenException('无纠错查看权限');}}
 private view(r:Correction){const {ownerId,money,...rest}=r;return {...rest,before:maskedTraveller(r.before),proposed:maskedTraveller(r.proposed),money:money?{kind:money.kind,state:money.state,amountFen:money.amountFen,paidAt:money.paidAt,error:money.error?'资金结果待核对，请查询原记录或联系客服':undefined}:undefined,mode:'LOCAL_SIMULATION',financialFlowAvailable:true};}
 private read(db:DatabaseSync,id:string):Correction {const row=db.prepare('SELECT body FROM ticket_corrections WHERE id=?').get(id);if(!row)throw new NotFoundException('纠错申请不存在');return JSON.parse(String(row.body));}
 private order(db:DatabaseSync,id:string,owner?:string):BusOrder {const row=owner?db.prepare('SELECT body FROM bus_orders WHERE id=? AND owner_id=?').get(id,owner):db.prepare('SELECT body FROM bus_orders WHERE id=?').get(id);if(!row)throw new NotFoundException('订单不存在或无权访问');return JSON.parse(String(row.body));}
 private ticket(db:DatabaseSync,orderId:string,id:string):BusTicket {const row=db.prepare('SELECT body FROM bus_tickets WHERE id=? AND order_id=?').get(id,orderId);if(!row)throw new NotFoundException('票券不存在');return JSON.parse(String(row.body));}
 private current(db:DatabaseSync,order:BusOrder,t:BusTicket):Traveller {
  const row=db.prepare("SELECT body FROM ticket_corrections WHERE ticket_id=? AND json_extract(body,'$.state')='APPLIED' ORDER BY rowid DESC LIMIT 1").get(t.id);
  if(row)return (JSON.parse(String(row.body)) as Correction).proposed;
  const person=order.passengers.find(p=>'id' in p&&p.id===t.passengerId);if(!person||!('documentNumber' in person))throw new ConflictException('原乘客资料不完整');return person;
 }
 private guard(db:DatabaseSync,order:BusOrder,t:BusTicket,held=false,allowExpired=false){
  requireRunningTrip(db,order.selection.tripId);
  if(!canDisplayTickets(db,order))throw new ConflictException('原订单收款与座位尚未核对');
  const end=Date.parse(order.selection.departureAt);if(!Number.isFinite(end)||(!allowExpired&&Date.now()>=end))throw new ConflictException('已到上车站发车时刻，不能常规纠错');
  if(!held&&pendingTicketMoney(db,t.id))throw new ConflictException('退差价尚未确认完成，请先核对原售后结果');
  const row=db.prepare("SELECT body FROM catalog_items WHERE kind='trips' AND id=?").get(t.tripId),trip=row?JSON.parse(String(row.body)) as Trip:undefined;
  if(!trip?.enabled||Date.parse(trip.stopTimes?.find(s=>s.stationId===t.fromId)?.departureAt||'')!==end)throw new ConflictException('班次已停用或上车时刻已变化，请联系客服协调');
  if(db.prepare('SELECT 1 FROM bus_checkins WHERE ticket_id=?').get(t.id))throw new ConflictException('乘客已检票，不能常规纠错');
  const restriction=db.prepare('SELECT kind FROM ticket_restrictions WHERE ticket_id=?').get(t.id);
  if(held?restriction?.kind!=='CORRECTION_PENDING':!!restriction)throw new ConflictException('票券已有售后限制或限制状态冲突');
  if(db.prepare('SELECT 1 FROM refund_ticket_claims WHERE ticket_id=?').get(t.id))throw new ConflictException('票券正在退票，不可纠错');
 }
 private assess(db:DatabaseSync,order:BusOrder,t:BusTicket,proposed:Traveller){
  const pricing=order.pricing;if(!pricing)throw new ConflictException('原计价快照不完整');
  const next=passengerFare(proposed.birthDate,pricing.rideDate,pricing.adultFareFen,pricing.ruleVersion);
  next.unitFareFen=Math.max(0,next.unitFareFen-(pricing.tickets.find(l=>l.passengerId===t.passengerId)?.discountFen||0));
  const tickets=db.prepare('SELECT body FROM bus_tickets WHERE order_id=?').all(order.id).map(row=>JSON.parse(String(row.body)) as BusTicket);
  for(const other of tickets.filter(x=>x.id!==t.id)){const person=this.current(db,order,other);if(person.documentType===proposed.documentType&&person.documentNumber===proposed.documentNumber)throw new ConflictException('更正后的证件与本订单其他乘客重复');}
  // Evaluate against other passengers' last effective identity. Pending corrections
  // still block actual child check-in and refund approval, but must not deadlock
  // harmless name corrections of two accompanying adults in the same group.
  const remaining=tickets.filter(x=>!db.prepare('SELECT 1 FROM refund_ticket_claims WHERE ticket_id=?').get(x.id));
  let children=0,adults=0;
  for(const ticket of remaining){const q=ticket.id===t.id?next:{ticketType:ticket.ticketType,eligibleCompanion:eligibleCompanion(order,ticket)};
   if(q.ticketType==='CHILD_HALF')children++;
   if(q.eligibleCompanion)adults++;
  }
  return {...next,differenceFen:next.unitFareFen-t.unitFareFen,needsCoordination:children>0 && adults===0};
 }
 private save(db:DatabaseSync,r:Correction,actor:string,action:string){
  if(['APPLIED','PAYMENT_APPLIED','DIFFERENCE_REFUNDED'].includes(action))ticketNotice(db,r.orderId,'correction:'+r.id+':'+action,action==='DIFFERENCE_REFUNDED'?'纠错退差价已确认':'乘客资料更正已生效',action==='DIFFERENCE_REFUNDED'?'可在纠错记录查看原路退款结果':'请查看当前票券；退差价如仍处理中，到账结果会另行记录');
  r.version++;r.updatedAt=new Date().toISOString();db.prepare('UPDATE ticket_corrections SET body=? WHERE id=?').run(JSON.stringify(r),r.id);
  db.prepare('INSERT INTO correction_events(correction_id,actor_id,action,body,created_at) VALUES(?,?,?,?,?)').run(r.id,actor,action,JSON.stringify({version:r.version,state:r.state,reason:r.reviewReason||r.reason,evidenceSummary:r.evidenceSummary,samePerson:r.samePerson,differenceFen:r.differenceFen}),r.updatedAt);
 }
 board(p:Principal){const u=this.identity(p),user=p.role==='USER',actorId=user?this.actor(p):u.id;if(!user&&(p.role!=='ADMIN'||!u.permissions.some(x=>['admin.support','admin.refunds.execute'].includes(x))))throw new ForbiddenException('无纠错查看权限');return this.catalog.transaction(db=>({actorId,user,canReview:!user&&u.permissions.includes('admin.support'),canExecute:!user&&u.permissions.includes('admin.refunds.execute'),corrections:(user?db.prepare('SELECT body FROM ticket_corrections WHERE owner_id=? ORDER BY rowid DESC LIMIT 100').all(actorId):db.prepare('SELECT body FROM ticket_corrections ORDER BY rowid DESC LIMIT 100').all()).map(row=>this.view(JSON.parse(String(row.body))))}));}
 selection(p:Principal,orderId:string){const owner=this.actor(p);return this.catalog.transaction(db=>{const order=this.order(db,orderId,owner);return {deadline:order.selection.departureAt,tickets:db.prepare('SELECT body FROM bus_tickets WHERE order_id=? ORDER BY rowid').all(orderId).map(row=>{const t=JSON.parse(String(row.body)) as BusTicket;let unavailable='';try{this.guard(db,order,t);}catch(e){unavailable=e instanceof Error?e.message:'暂不可纠错';}return {id:t.id,version:t.correctionVersion||0,person:maskedTraveller(this.current(db,order,t)),unavailable};})};});}
 quote(p:Principal,orderId:string,value:unknown){const owner=this.actor(p),data=obj(value);return this.catalog.transaction(db=>{const order=this.order(db,orderId,owner),t=this.ticket(db,orderId,str(data.ticketId,'票券',80));this.guard(db,order,t);if(data.ticketVersion!==(t.correctionVersion||0))throw new ConflictException('票券已更正，请刷新');const before=this.current(db,order,t),proposed={...before,...normalizePassenger(obj(data.proposed),before)};const cost=this.assess(db,order,t,proposed);return {...cost,proposed:maskedTraveller(proposed),deadline:order.selection.departureAt,priceToken:hash({ticket:t,proposed,cost}),financialFlowAvailable:true};});}
 apply(p:Principal,orderId:string,value:unknown){const owner=this.actor(p),data=obj(value),requestKey=key(data.requestKey),ticketId=str(data.ticketId,'票券',80),reason=str(data.reason,'纠错原因'),input=obj(data.proposed),payloadHash=hash({orderId,ticketId,ticketVersion:data.ticketVersion,proposed:input,reason,priceToken:data.priceToken});
  return this.catalog.transaction(db=>{const old=db.prepare('SELECT body,payload_hash FROM ticket_corrections WHERE owner_id=? AND request_key=?').get(owner,requestKey);if(old){if(old.payload_hash!==payloadHash)throw new ConflictException('请求标识已用于其他纠错');return this.view(JSON.parse(String(old.body)));}
   const order=this.order(db,orderId,owner),t=this.ticket(db,orderId,ticketId);this.guard(db,order,t);if(data.ticketVersion!==(t.correctionVersion||0))throw new ConflictException('票券已更正，请刷新');
   const before=this.current(db,order,t),proposed={...before,...normalizePassenger(input,before)};if(JSON.stringify(before)===JSON.stringify(proposed))throw new BadRequestException('资料未发生变化');
   const cost=this.assess(db,order,t,proposed);if(data.priceToken!==hash({ticket:t,proposed,cost}))throw new ConflictException('资料或陪同资格已变化，请重新试算核对');
   const at=new Date().toISOString(),r:Correction={id:randomUUID(),orderId,ticketId,ownerId:owner,version:0,ticketVersion:t.correctionVersion||0,state:'PENDING',before,proposed,reason,differenceFen:cost.differenceFen,newFareFen:cost.unitFareFen,deadline:order.selection.departureAt,createdAt:at,updatedAt:at};
   holdTicket(db,t.id,'CORRECTION_PENDING',owner);db.prepare('INSERT INTO ticket_corrections VALUES(?,?,?,?,?,?,?)').run(r.id,orderId,t.id,owner,requestKey,payloadHash,JSON.stringify(r));this.save(db,r,owner,'REQUESTED');return this.view(r);
  });
 }
 detail(p:Principal,id:string){return this.catalog.transaction(db=>{const r=this.read(db,id);this.readable(p,r);return {correction:this.view(r),events:db.prepare('SELECT actor_id,action,body,created_at FROM correction_events WHERE correction_id=? ORDER BY seq').all(id)};});}
 result(p:Principal,requestKey:string){const owner=this.actor(p);key(requestKey);return this.catalog.transaction(db=>{const row=db.prepare('SELECT body FROM ticket_corrections WHERE owner_id=? AND request_key=?').get(owner,requestKey);return {correction:row?this.view(JSON.parse(String(row.body))):null};});}
 review(p:Principal,id:string,value:unknown){const actor=this.actor(p,true),data=obj(value),reason=str(data.reason,'审核说明'),evidence=str(data.evidenceSummary,'核验依据摘要',600);if(typeof data.samePerson!=='boolean')throw new BadRequestException('请明确能否核实同一人');
  return this.catalog.transaction(db=>{const r=this.read(db,id);if(r.version!==data.version)throw new ConflictException('申请已更新，请查询原结果');if(r.state==='APPLIED'||r.money)throw new ConflictException('更正已生效或资金单已建立，不能重复审核');
   const order=this.order(db,r.orderId),t=this.ticket(db,r.orderId,r.ticketId);this.guard(db,order,t,true);if((t.correctionVersion||0)!==r.ticketVersion)throw new ConflictException('原票版本已变化');
   r.reviewedBy=actor;r.reviewReason=reason;r.evidenceSummary=evidence;r.samePerson=data.samePerson===true;
   if(!data.samePerson)r.state='VERIFICATION_REQUIRED';
   else {const cost=this.assess(db,order,t,r.proposed);r.differenceFen=cost.differenceFen;r.newFareFen=cost.unitFareFen;
    if(cost.needsCoordination)r.state='COORDINATION';
    else if(cost.differenceFen>0){r.state='AWAITING_PAYMENT';r.money={kind:'PAYMENT',state:'PENDING',approvedAt:new Date().toISOString(),amountFen:cost.differenceFen,payment:{id:'CP'+r.id.replace(/-/g,''),orderId:order.id,amountFen:cost.differenceFen,currency:'CNY',appId:'local-app',merchantId:'local-merchant',deadline:r.deadline}};}
    else {if(cost.differenceFen<0){seedTicketFunding(db,order,t);const refunds=allocateTicketRefund(db,order,t,r.id,-cost.differenceFen,'CORRECTION',newestPaymentSources(db,t.id));r.money={kind:'REFUND',state:'PENDING',approvedAt:new Date().toISOString(),amountFen:-cost.differenceFen,refunds};}this.applyIdentity(db,r,order,t,cost);}
   }
   this.save(db,r,actor,r.appliedAt?'APPLIED':'REVIEW_RECORDED');return this.view(r);
  });
 }
 private applyIdentity(db:DatabaseSync,r:Correction,order:BusOrder,t:BusTicket,cost:ReturnType<TicketCorrectionsService['assess']>){
  r.state='APPLIED';r.appliedAt=new Date().toISOString();t.name=r.proposed.name;t.ticketType=cost.ticketType;t.unitFareFen=cost.unitFareFen;t.eligibleCompanion=cost.eligibleCompanion;t.correctionVersion=r.ticketVersion+1;
  db.prepare('UPDATE bus_tickets SET body=? WHERE id=?').run(JSON.stringify(t),t.id);db.prepare("DELETE FROM ticket_restrictions WHERE ticket_id=? AND kind='CORRECTION_PENDING'").run(t.id);
  const active=db.prepare('SELECT body FROM bus_tickets WHERE order_id=?').all(order.id).map(row=>JSON.parse(String(row.body)) as BusTicket).filter(x=>!db.prepare('SELECT 1 FROM refund_ticket_claims WHERE ticket_id=?').get(x.id));
  const adults=active.filter(x=>eligibleCompanion(order,x));active.filter(x=>x.ticketType==='CHILD_HALF').forEach((child,i)=>{child.companionId=adults[i % adults.length].passengerId;db.prepare('UPDATE bus_tickets SET body=? WHERE id=?').run(JSON.stringify(child),child.id);});
 }
 async preparePayment(p:Principal,id:string){const owner=this.actor(p);const r=this.catalog.transaction(db=>{const r=this.read(db,id);if(r.ownerId!==owner)throw new NotFoundException('纠错申请不存在');if(r.state!=='AWAITING_PAYMENT'||r.money?.kind!=='PAYMENT'||Date.now()>=Date.parse(r.deadline))throw new ConflictException('补款已截止或当前不能补款，请查询原结果');const o=this.order(db,r.orderId),t=this.ticket(db,r.orderId,r.ticketId);this.guard(db,o,t,true);if(this.assess(db,o,t,r.proposed).needsCoordination)throw new ConflictException('陪同资格已变化，请联系客服');return r;});await this.reconcile(r.id);return this.detail(p,id);}
 async simulatePay(p:Principal,id:string){await this.preparePayment(p,id);const r=this.catalog.transaction(db=>this.read(db,id));if(r.state==='APPLIED')return this.detail(p,id);if(r.money?.state!=='UNPAID'||!r.money.payment)throw new ConflictException('补款结果待核对，不能重复付款');await this.payments.simulatePay(r.money.payment);await this.reconcile(id);return this.detail(p,id);}
 async recover(p:Principal,id:string){this.catalog.transaction(db=>this.readable(p,this.read(db,id)));await this.reconcile(id);return this.detail(p,id);}
 async simulateRefund(p:Principal,id:string){const u=this.identity(p);if(p.role!=='ADMIN'||!u.permissions.includes('admin.refunds.execute'))throw new ForbiddenException('需要财务退款权限');const r=this.catalog.transaction(db=>this.read(db,id));if(r.money?.kind!=='REFUND')throw new ConflictException('没有退差价资金单');await this.reconcile(id);for(const intent of r.money.refunds||[])await this.refunds.simulateSuccess(intent);await this.reconcile(id);return this.detail(p,id);}
 private acceptPayment(db:DatabaseSync,r:Correction,result:GatewayResult){
  const m=r.money!,intent=m.payment!;
  if(r.state==='APPLIED'&&m.state==='PAID')return; // An older in-flight query cannot undo a committed receipt.
  const manual=(reason:string)=>{r.state='MANUAL';r.manualReason=reason;m.state='REVIEW';m.error=reason;};
  if(!paymentMatches(intent,result)){manual('PAYMENT_IDENTITY_MISMATCH');return;}
  if(result.state==='PAID'){
   if(!result.transactionId||!result.paidAt||!Number.isFinite(Date.parse(result.paidAt))){manual('INVALID_RECEIPT');return;}
   if(tripSuspended(db,this.order(db,r.orderId).selection.tripId)&&(Date.parse(result.paidAt)<Date.parse(m.approvedAt)||Date.parse(result.paidAt)>Date.now())){manual('INVALID_RECEIPT_TIME');return;}
   const old=db.prepare('SELECT * FROM payment_receipts WHERE payment_id=? OR transaction_id=?').get(intent.id,result.transactionId);
   if(old&&(old.payment_id!==intent.id||old.transaction_id!==result.transactionId||old.amount_fen!==intent.amountFen||old.paid_at!==result.paidAt)){manual('RECEIPT_CONFLICT');return;}
   db.prepare('INSERT OR IGNORE INTO payment_receipts VALUES(?,?,?,?,?,?,?)').run(intent.id,result.transactionId,r.orderId,intent.amountFen,intent.currency,result.paidAt,'LOCAL_SIMULATION');
   m.paidAt=result.paidAt;
   if(tripSuspended(db,this.order(db,r.orderId).selection.tripId)){m.state='PAID';r.state='MANUAL';r.manualReason='TRIP_SUSPENDED';m.error=undefined;return;}
   if(r.state==='APPLIED'){m.state='PAID';return;}
   const order=this.order(db,r.orderId),t=this.ticket(db,r.orderId,r.ticketId);let cost:ReturnType<TicketCorrectionsService['assess']>;
   try{
    if(supplementOutcome(m.approvedAt,r.deadline,result.paidAt,Date.now())!=='APPLY'){manual('PAID_AT_OR_AFTER_DEADLINE');return;}
    this.guard(db,order,t,true,true);
    cost=this.assess(db,order,t,r.proposed);if((t.correctionVersion||0)!==r.ticketVersion||cost.needsCoordination||cost.differenceFen!==intent.amountFen)throw new ConflictException('资格或票券版本已变化');
   }catch{manual('PAID_REQUIRES_MANUAL_REVIEW');return;}
   seedTicketFunding(db,order,t);db.prepare('INSERT OR IGNORE INTO ticket_funding VALUES(?,?,?)').run(t.id,intent.id,intent.amountFen);
   this.applyIdentity(db,r,order,t,cost);m.state='PAID';m.error=undefined;r.manualReason=undefined;
  }else if(result.state==='CLOSED'){
   if(result.transactionId||result.paidAt||m.state==='PAID'){manual('CLOSE_RECEIPT_CONFLICT');return;}
   m.state='CLOSED';r.state='MANUAL';r.manualReason='EXPIRED_UNPAID';m.error=undefined;
  }else if(result.state==='UNPAID'){if(m.state!=='PAID'&&m.state!=='CLOSED'&&m.state!=='REVIEW'){m.state='UNPAID';m.error=undefined;}}
  else if(['UNKNOWN','ABSENT'].includes(result.state)){if(!['PAID','CLOSED','REVIEW'].includes(m.state)){m.state='PENDING';m.error='RESULT_UNKNOWN';}}
  else manual('INVALID_GATEWAY_STATE');
 }
 async settleSuspended(id:string){
  this.catalog.transaction(db=>{const r=this.read(db,id);if(!tripSuspended(db,this.order(db,r.orderId).selection.tripId))throw new ConflictException('班次未停运');});
  await this.reconcile(id);
 }
 private async reconcile(id:string){
  const initial=this.catalog.transaction(db=>this.read(db,id));if(!initial.money)return;
  const m=initial.money;if((m.kind==='PAYMENT'&&initial.state==='APPLIED'&&m.state==='PAID')||m.state==='SUCCEEDED')return;
  try{
   if(m.kind==='PAYMENT'){
    let result=await this.payments.query(m.payment!);if(this.stopped)return;
    if(paymentMatches(m.payment!,result)&&['ABSENT','UNPAID'].includes(result.state)&&!['PAID','REVIEW','CLOSED'].includes(m.state)){
     result=(this.catalog.transaction(db=>tripSuspended(db,this.order(db,initial.orderId).selection.tripId))||Date.now()>=Date.parse(initial.deadline))?await this.payments.close(m.payment!):result.state==='ABSENT'?await this.payments.ensure(m.payment!):result;
    }
    if(this.stopped)return;
    this.catalog.transaction(db=>{const r=this.read(db,id),before=JSON.stringify(r);this.acceptPayment(db,r,result);if(JSON.stringify(r)!==before)this.save(db,r,'correction-money',r.state==='APPLIED'?'PAYMENT_APPLIED':'PAYMENT_CHECKED');});
   }else{
    for(const intent of m.refunds||[]){let result=await this.refunds.query(intent);if(this.stopped)return;if(result.state==='ABSENT')result=await this.refunds.ensure(intent);if(this.stopped)return;
     this.catalog.transaction(db=>{const r=this.read(db,id);if(!this.refunds.matches(intent,result)){r.money!.state='REVIEW';r.money!.error='REFUND_MISMATCH';this.save(db,r,'correction-money','REFUND_REVIEW');return;}if(result.state==='SUCCEEDED')commitMoneyRefund(db,result);});
    }
    this.catalog.transaction(db=>{const r=this.read(db,id),all=(r.money?.refunds||[]).every(i=>!!db.prepare('SELECT 1 FROM refund_receipts WHERE refund_id=?').get(i.id));if(all&&r.money!.state!=='SUCCEEDED'){r.money!.state='SUCCEEDED';r.money!.error=undefined;this.save(db,r,'correction-money','DIFFERENCE_REFUNDED');}});
   }
  }catch{if(!this.stopped)this.catalog.transaction(db=>{const r=this.read(db,id);if(r.money&&r.money.state!=='SUCCEEDED'&&!(r.state==='APPLIED'&&r.money.state==='PAID')){r.money.error='GATEWAY_OR_COMMIT_UNCERTAIN';db.prepare('UPDATE ticket_corrections SET body=? WHERE id=?').run(JSON.stringify(r),id);}});}
 }
  onModuleInit() {
    if (demoEnabled()&&process.env.CORRECTION_WORKER_ENABLED!=='false'&&process.env.PAYMENT_WORKER_ENABLED!=='false') {
      this.timer = setInterval(() => {
        if (this.running) return;
        this.running = this.sweep()
          .catch(() => reportWorkerFailure('ticket-corrections'))
          .finally(() => { this.running = undefined; });
      }, 5000);
      this.timer.unref();
    }
  }
 async onModuleDestroy(){this.stopped=true;if(this.timer)clearInterval(this.timer);await this.running;}
 async sweep(){if(this.stopped||!demoEnabled())return;const rows=this.catalog.transaction(db=>{const q=db.prepare("SELECT rowid cursor,id FROM ticket_corrections WHERE rowid>? AND json_extract(body,'$.money') IS NOT NULL AND json_extract(body,'$.money.state') NOT IN ('PAID','SUCCEEDED') ORDER BY rowid LIMIT 100");let rows=q.all(this.cursor);if(!rows.length){this.cursor=0;rows=q.all(0);}return rows;});for(const r of rows){if(this.stopped)break;await this.reconcile(String(r.id));this.cursor=Number(r.cursor);}}
}
