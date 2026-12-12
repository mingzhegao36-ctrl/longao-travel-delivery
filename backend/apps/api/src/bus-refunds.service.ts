import { reportWorkerFailure } from './worker-observation.js';
import { checkSelfRefund } from './local-self-refund.js';
import { selfRefundActor, selfRefundEnabled } from './self-refund-policy.js';
import {ticketNotice} from './ticket-notices.js';
import {requireRebookingTarget} from './rebooking-guard.js';
import { tripSuspended, requireRunningTrip, suspensionOwnsTicket } from './trip-suspension.js';
import {BadRequestException,ConflictException,ForbiddenException,Inject,Injectable,NotFoundException,type OnModuleDestroy,type OnModuleInit} from '@nestjs/common';
import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {CatalogService} from './catalog.service.js';
import {AuthService,demoEnabled} from './auth.service.js';
import type {Principal} from './access.js';
import {canDisplayTickets,eligibleCompanion,type BusTicket} from './bus-tickets.js';
import type {BusOrder} from './bus-orders.service.js';
import {holdTicket} from './ticket-restrictions.js';
import {LocalRefundGateway,type RefundIntent} from './refund-gateway.js';
import {refundCost,refundRate} from './refund-policy.js';
import {pendingTicketMoney,seedTicketFunding,newestPaymentSources,allocateTicketRefund,commitMoneyRefund} from './ticket-money.js';

type State='PENDING'|'COORDINATION'|'APPROVED'|'PROCESSING'|'SUCCEEDED'|'REJECTED'|'WITHDRAWN'|'REVIEW'|'SUPERSEDED';
interface Line {ticketId:string;passengerId:string;nameMasked:string;paidFen:number;feeFen:number;refundFen:number;rate:number;appliedAt:string}
export interface BusRefund {selfService?:boolean;selfTargetId?:string;tripSuspended?:boolean;id:string;orderId:string;ownerId:string;version:number;state:State;lines:Line[];withdrawnLines?:(Line & {withdrawnAt:string})[];amountFen:number;feeFen:number;createdAt:string;updatedAt:string;reason:string;reviewReason?:string;reviewedBy?:string;executedBy?:string;intent:RefundIntent;intents?:RefundIntent[];lastError?:string;mode:'LOCAL_SIMULATION'}
function obj(v:unknown){if(!v||typeof v!=='object'||Array.isArray(v))throw new BadRequestException('表单无效');return v as Record<string,unknown>;}
function str(v:unknown,label:string,max=200){if(typeof v!=='string'||!v.trim()||v.trim().length>max||/[\u0000-\u001f\u007f]/.test(v))throw new BadRequestException(label+'无效');return v.trim();}
function key(v:unknown){const s=str(v,'请求标识',80);if(!/^[A-Za-z0-9_-]{16,80}$/.test(s))throw new BadRequestException('请求标识无效');return s;}
function ids(v:unknown){if(!Array.isArray(v)||!v.length||v.length>9)throw new BadRequestException('请选择 1 至 9 张票');const a=v.map(s=>str(s,'票号',80)).sort();if(new Set(a).size!==a.length)throw new BadRequestException('票券不可重复');return a;}
function hash(v:unknown){return createHash('sha256').update(JSON.stringify(v)).digest('hex');}
@Injectable()
export class BusRefundsService implements OnModuleInit,OnModuleDestroy {
  private timer?:ReturnType<typeof setInterval>;private running?:Promise<void>;private stopped=false;private sweepCursor=0;
  constructor(@Inject(CatalogService) private readonly catalog:CatalogService,@Inject(AuthService) private readonly auth:AuthService,@Inject(LocalRefundGateway) private readonly gateway:LocalRefundGateway){}
  private identity(p:Principal){const u=this.auth.demoUsers.get(p.identity.id);if(!demoEnabled()||!p.demo||!u?.enabled||!u.roles.includes(p.role))throw new ForbiddenException('退款当前仅供有效本地演示身份使用');return u;}
  private owner(p:Principal){const u=this.identity(p);if(p.role!=='USER'||!u.permissions.includes('own.support'))throw new ForbiddenException('请以用户身份办理本人退票');return u.id;}
  private manager(p:Principal,permission:string){const u=this.identity(p);if(p.role!=='ADMIN'||!u.permissions.includes(permission))throw new ForbiddenException('没有此退款操作权限');return u.id;}
  private order(db:DatabaseSync,id:string,owner?:string):BusOrder{const row=owner?db.prepare('SELECT body FROM bus_orders WHERE id=? AND owner_id=?').get(id,owner):db.prepare('SELECT body FROM bus_orders WHERE id=?').get(id);if(!row)throw new NotFoundException('订单不存在或无权访问');return JSON.parse(String(row.body));}
  private read(db:DatabaseSync,id:string):BusRefund {const row=db.prepare('SELECT body FROM bus_refunds WHERE id=?').get(id);if(!row)throw new NotFoundException('退票申请不存在');return JSON.parse(String(row.body));}
  private save(db:DatabaseSync,r:BusRefund,actor:string,action:string){if(action==='REFUND_SUCCEEDED')ticketNotice(db,r.orderId,'refund:'+r.id,'退票退款已确认','本申请退款 '+(r.amountFen/100).toFixed(2)+' 元，所退票券已作废并释放座位');r.version++;r.updatedAt=new Date().toISOString();db.prepare('UPDATE bus_refunds SET body=? WHERE id=?').run(JSON.stringify(r),r.id);db.prepare('INSERT INTO refund_events(refund_id,actor_id,action,body,created_at) VALUES(?,?,?,?,?)').run(r.id,actor,action,JSON.stringify({version:r.version,state:r.state,reason:r.reviewReason||r.reason,amountFen:r.amountFen}),r.updatedAt);}
  private version(r:BusRefund,v:unknown){if(r.version!==v)throw new ConflictException('退票状态已更新，请刷新核对');}
  private view(r:BusRefund){const {intent,intents,ownerId,lastError,selfService,selfTargetId,...rest}=r;return {...rest,lastError:lastError?'退款结果待核对，请查询原退款单或联系公司处理':undefined};}
  private readable(p:Principal,r:BusRefund){const u=this.identity(p);if(p.role==='USER'){if(!u.permissions.includes('own.support')||r.ownerId!==u.id)throw new NotFoundException('退票申请不存在');}else if(p.role!=='ADMIN'||!u.permissions.some(x=>['admin.refunds.review','admin.refunds.execute'].includes(x)))throw new ForbiddenException('无退款查看权限');}
  board(p:Principal){const u=this.identity(p),user=p.role==='USER';if(user)this.owner(p);else if(p.role!=='ADMIN'||!u.permissions.some(x=>['admin.refunds.review','admin.refunds.execute'].includes(x)))throw new ForbiddenException('无退款查看权限');return this.catalog.transaction(db=>({actorId:u.id,user,canReview:!user&&u.permissions.includes('admin.refunds.review'),canExecute:!user&&u.permissions.includes('admin.refunds.execute'),refunds:(user?db.prepare('SELECT body FROM bus_refunds WHERE owner_id=? ORDER BY rowid DESC LIMIT 100').all(u.id):db.prepare('SELECT body FROM bus_refunds ORDER BY rowid DESC LIMIT 100').all()).map(row=>this.view(JSON.parse(String(row.body)))),mode:'LOCAL_SIMULATION'}));}
  detail(p:Principal,id:string){return this.catalog.transaction(db=>{const r=this.read(db,id);this.readable(p,r);return {refund:this.view(r),events:db.prepare('SELECT actor_id,action,body,created_at FROM refund_events WHERE refund_id=? ORDER BY seq').all(id)};});}
  result(p:Principal,requestKey:string){const owner=this.owner(p);key(requestKey);return this.catalog.transaction(db=>{const row=db.prepare('SELECT body FROM bus_refunds WHERE owner_id=? AND request_key=?').get(owner,requestKey);return {refund:row?this.view(JSON.parse(String(row.body))):null};});}
  selection(p:Principal,orderId:string){const owner=this.owner(p);return this.catalog.transaction(db=>{const order=this.order(db,orderId,owner);return {orderId,routeName:order.selection.routeName,originDepartureAt:order.selection.originDepartureAt,departureAt:order.selection.departureAt,serverTime:new Date().toISOString(),tickets:db.prepare('SELECT id,body FROM bus_tickets WHERE order_id=? ORDER BY rowid').all(orderId).map(row=>{const t=JSON.parse(String(row.body)) as BusTicket;const held=db.prepare('SELECT kind FROM ticket_restrictions WHERE ticket_id=?').get(t.id),used=!!db.prepare('SELECT 1 FROM bus_checkins WHERE ticket_id=?').get(t.id);return {id:t.id,nameMasked:Array.from(t.name)[0]+'**',ticketType:t.ticketType,paidFen:t.unitFareFen,available:Date.now()<Date.parse(order.selection.departureAt)&&!tripSuspended(db,order.selection.tripId)&&canDisplayTickets(db,order)&&!held&&!used&&!pendingTicketMoney(db,t.id),state:used?'CHECKED_IN':pendingTicketMoney(db,t.id)?'退差价待确认':held?.kind||'AVAILABLE'};}),mode:'LOCAL_SIMULATION'};});}
  private coordinated(db:DatabaseSync,order:BusOrder,extra:string[]=[]){
    const tickets=db.prepare('SELECT body FROM bus_tickets WHERE order_id=?').all(order.id).map(row=>JSON.parse(String(row.body)) as BusTicket);
    const removed=new Set([...extra,...tickets.filter(t=>!!db.prepare('SELECT 1 FROM refund_ticket_claims WHERE ticket_id=?').get(t.id)).map(t=>t.id)]);
    const remaining=tickets.filter(t=>!removed.has(t.id));const pricing=order.pricing?.tickets;
    if(!pricing||pricing.length!==tickets.length)throw new ConflictException('原乘客资格快照不完整');
    return !remaining.some(t=>t.ticketType==='CHILD_HALF') || 0 < remaining.filter(t=>eligibleCompanion(order,t)&&!db.prepare("SELECT 1 FROM ticket_restrictions WHERE ticket_id=? AND kind='CORRECTION_PENDING'").get(t.id)).length;
  }
  private quoteIn(db:DatabaseSync,owner:string,orderId:string,ticketIds:string[],now:number){
    const order=this.order(db,orderId,owner);requireRunningTrip(db,order.selection.tripId);if(!canDisplayTickets(db,order))throw new ConflictException('付款或原座位尚未核对，不可普通退票');
    const receipt=db.prepare('SELECT * FROM payment_receipts WHERE order_id=? AND payment_id=?').get(orderId,order.paymentId!);if(!receipt)throw new ConflictException('原收款流水不存在');
    const rate = refundRate(order.selection.departureAt, now, 'PASSENGER');
    const appliedAt = new Date(now).toISOString();
    const lines=ticketIds.map(ticketId=>{const row=db.prepare('SELECT body FROM bus_tickets WHERE id=? AND order_id=?').get(ticketId,orderId);if(!row)throw new NotFoundException('票券不存在或不属于此订单');const t=JSON.parse(String(row.body)) as BusTicket;
      if(pendingTicketMoney(db,ticketId))throw new ConflictException('退差价尚未确认完成，请先核对原资金结果');
      if(db.prepare('SELECT 1 FROM bus_checkins WHERE ticket_id=?').get(ticketId)||db.prepare('SELECT 1 FROM ticket_restrictions WHERE ticket_id=?').get(ticketId)||db.prepare('SELECT 1 FROM refund_ticket_claims WHERE ticket_id=?').get(ticketId))throw new ConflictException('票券已核销、已申请退款或存在其他售后限制');
      return {ticketId,passengerId:t.passengerId,nameMasked:Array.from(t.name)[0]+'**',paidFen:t.unitFareFen,...refundCost(t.unitFareFen,rate),rate,appliedAt};});
    const amountFen=lines.reduce((s,l)=>s+l.refundFen,0),feeFen=lines.reduce((s,l)=>s+l.feeFen,0);
    const occupied=Number(db.prepare("SELECT COALESCE(SUM(json_extract(body,'$.amountFen')),0) total FROM bus_refunds WHERE order_id=? AND json_extract(body,'$.state') NOT IN ('REJECTED','WITHDRAWN')").get(orderId)!.total);
    const paid=Number(db.prepare('SELECT COALESCE(SUM(amount_fen),0) n FROM payment_receipts WHERE order_id=?').get(orderId)!.n),difference=Number(db.prepare("SELECT COALESCE(SUM(a.amount_fen),0) n FROM ticket_money_refunds a JOIN ticket_corrections c ON c.id=a.parent_id WHERE c.order_id=? AND a.kind='CORRECTION'").get(orderId)!.n);
    if(occupied+amountFen+difference>paid)throw new ConflictException('申请超过原交易剩余可退额度');
    if (!this.coordinated(db,order,ticketIds)) throw new ConflictException('退掉最后一名陪同成人时，请同时选择全部儿童票');
    return {order,receipt,lines,amountFen,feeFen,needsCoordination:false};
  }
  quote(p:Principal,orderId:string,value:unknown){const owner=this.owner(p),data=obj(value),ticketIds=ids(data.ticketIds);return this.catalog.transaction(db=>{const q=this.quoteIn(db,owner,orderId,ticketIds,Date.now());return {lines:q.lines,amountFen:q.amountFen,feeFen:q.feeFen,needsCoordination:q.needsCoordination,priceToken:hash({ticketIds,lines:q.lines.map(({appliedAt,...l})=>l)}),notice:'费率以成功提交申请时为准；退款成功后释放座位'};});}
  apply(p:Principal,orderId:string,value:unknown,selfTargetId?:string){const owner=this.owner(p),data=obj(value),ticketIds=ids(data.ticketIds),requestKey=key(data.requestKey),reason=str(data.reason,'退票原因'),payloadHash=hash({orderId,ticketIds,reason,priceToken:data.priceToken});
    return this.catalog.transaction(db=>{const old=db.prepare('SELECT body,payload_hash FROM bus_refunds WHERE owner_id=? AND request_key=?').get(owner,requestKey);if(old){if(old.payload_hash!==payloadHash)throw new ConflictException('请求标识已用于不同申请');return this.view(JSON.parse(String(old.body)));}
      const now=Date.now(),q=this.quoteIn(db,owner,orderId,ticketIds,now);if(data.priceToken!==hash({ticketIds,lines:q.lines.map(({appliedAt,...l})=>l)}))throw new ConflictException('退票费用已变化，请重新核对');
      const id=randomUUID(),createdAt=new Date(now).toISOString(),r:BusRefund={id,orderId,ownerId:owner,version:0,state:q.needsCoordination?'COORDINATION':'PENDING',lines:q.lines,amountFen:q.amountFen,feeFen:q.feeFen,createdAt,updatedAt:createdAt,reason,mode:'LOCAL_SIMULATION',intent:{id,orderId,paymentId:orderPayment(q.order),paymentTransactionId:String(q.receipt.transaction_id),amountFen:q.amountFen,currency:'CNY',mode:'LOCAL_SIMULATION'}};
      if (!q.needsCoordination && selfRefundEnabled()) {
        r.selfService = true;
        r.selfTargetId = selfTargetId;
      }
      for(const line of r.lines){holdTicket(db,line.ticketId,'REFUND_PENDING',owner);db.prepare('INSERT INTO refund_ticket_claims VALUES(?,?)').run(line.ticketId,id);}
      db.prepare('INSERT INTO bus_refunds VALUES(?,?,?,?,?,?)').run(id,orderId,owner,requestKey,payloadHash,JSON.stringify(r));this.save(db,r,owner,'APPLIED');
      if (!selfTargetId) this.prepareSelf(db, r);
      return this.view(r);
    });
  }
  review(p:Principal,id:string,value:unknown){const actor=this.manager(p,'admin.refunds.review'),data=obj(value),reason=str(data.reason,'审核原因');if(!['APPROVE','REJECT'].includes(String(data.action)))throw new BadRequestException('审核动作无效');return this.catalog.transaction(db=>{const r=this.read(db,id);this.version(r,data.version);if(!['PENDING','COORDINATION'].includes(r.state))throw new ConflictException('当前状态不可审核');
    r.reviewReason=reason;r.reviewedBy=actor;
    requireRunningTrip(db,this.order(db,r.orderId).selection.tripId);
    if(data.action==='APPROVE'){requireRebookingTarget(db,r.id);const order=this.order(db,r.orderId);if(!this.coordinated(db,order))throw new ConflictException('剩余儿童陪同不足，请先由申请人确认调整退票范围');this.assertClaims(db,r);r.state='APPROVED';}
    else {this.releaseClaims(db,r);r.state='REJECTED';}
    this.save(db,r,actor,String(data.action));return this.view(r);
  });}
  withdraw(p:Principal,id:string,value:unknown){
    const owner=this.owner(p),data=obj(value);
    return this.catalog.transaction(db=>{
      const r=this.read(db,id);if(r.ownerId!==owner)throw new NotFoundException('退票申请不存在');
      // Recover an already completed withdrawal before touching current ticket claims.
      // Those tickets may now belong to a newer application.
      if(r.state==='WITHDRAWN')return this.view(r);
      requireRunningTrip(db,this.order(db,r.orderId).selection.tripId);
      this.version(r,data.version);
      if(!['PENDING','COORDINATION'].includes(r.state))throw new ConflictException('仅待审核或需协调的申请可自行撤回');
      this.releaseClaims(db,r);r.state='WITHDRAWN';this.save(db,r,owner,'WITHDRAWN');return this.view(r);
    });
  }
  withdrawTickets(p:Principal,id:string,value:unknown){
    const owner=this.owner(p),data=obj(value),ticketIds=ids(data.ticketIds),requestKey=key(data.requestKey),payloadHash=hash({id,ticketIds,version:data.version});
    return this.catalog.transaction(db=>{
      const r=this.read(db,id);if(r.ownerId!==owner)throw new NotFoundException('退票申请不存在');
      const old=db.prepare('SELECT payload_hash FROM refund_withdrawals WHERE owner_id=? AND request_key=?').get(owner,requestKey);
      if(old){if(old.payload_hash!==payloadHash)throw new ConflictException('请求标识已用于不同撤回操作');return this.view(r);}
      requireRunningTrip(db,this.order(db,r.orderId).selection.tripId);
      this.version(r,data.version);
      if(!['PENDING','COORDINATION'].includes(r.state))throw new ConflictException('仅待审核或需协调的申请可部分撤回');
      if(ticketIds.some(id=>!r.lines.some(l=>l.ticketId===id)))throw new ConflictException('所选票券已撤回或不属于本申请');
      if(ticketIds.length===r.lines.length)throw new BadRequestException('全部票券请使用整笔撤回');
      if(db.prepare('SELECT 1 FROM local_refund_gateway WHERE id=?').get(id)||db.prepare('SELECT 1 FROM refund_receipts WHERE refund_id=?').get(id))throw new ConflictException('退款交易已建立，不能修改申请金额');
      const selected=r.lines.filter(l=>ticketIds.includes(l.ticketId)),before={amountFen:r.amountFen,feeFen:r.feeFen},withdrawnAt=new Date().toISOString();
      this.releaseClaims(db,r,selected);
      r.withdrawnLines=[...(r.withdrawnLines||[]),...selected.map(l=>({...l,withdrawnAt}))];
      r.lines=r.lines.filter(l=>!ticketIds.includes(l.ticketId));
      r.amountFen=r.lines.reduce((sum,l)=>sum+l.refundFen,0);r.feeFen=r.lines.reduce((sum,l)=>sum+l.feeFen,0);r.intent={...r.intent,amountFen:r.amountFen};
      r.state=this.coordinated(db,this.order(db,r.orderId))?'PENDING':'COORDINATION';
      this.save(db,r,owner,'TICKETS_WITHDRAWN');
      const change={refundId:id,ticketIds,before,after:{amountFen:r.amountFen,feeFen:r.feeFen},version:r.version,withdrawnAt};
      db.prepare('INSERT INTO refund_withdrawals VALUES(?,?,?,?,?)').run(owner,requestKey,id,payloadHash,JSON.stringify(change));
      db.prepare("UPDATE refund_events SET body=? WHERE refund_id=? AND action='TICKETS_WITHDRAWN' AND json_extract(body,'$.version')=?").run(JSON.stringify({...change,state:r.state}),id,r.version);
      return this.view(r);
    });
  }
  withdrawalResult(p:Principal,requestKey:string){
    const owner=this.owner(p);key(requestKey);
    return this.catalog.transaction(db=>{const row=db.prepare('SELECT refund_id,body FROM refund_withdrawals WHERE owner_id=? AND request_key=?').get(owner,requestKey);if(!row)return {withdrawal:null,refund:null};const r=this.read(db,String(row.refund_id));this.readable(p,r);return {withdrawal:JSON.parse(String(row.body)),refund:this.view(r)};});
  }
  private assertClaims(db:DatabaseSync,r:BusRefund){for(const l of r.lines){const claim=db.prepare('SELECT refund_id FROM refund_ticket_claims WHERE ticket_id=?').get(l.ticketId),held=db.prepare('SELECT kind FROM ticket_restrictions WHERE ticket_id=?').get(l.ticketId);if(claim?.refund_id!==r.id||held?.kind!=='REFUND_PENDING'||db.prepare('SELECT 1 FROM bus_checkins WHERE ticket_id=?').get(l.ticketId))throw new ConflictException('票券与退款状态冲突，须人工核对');}}
  private releaseClaims(db:DatabaseSync,r:BusRefund,selected:Line[]=r.lines){
    this.assertClaims(db,r);
    // Once an adult refund has been sent, restoring a child's ticket must not
    // create an unaccompanied child. Pending adult applications can still be rejected.
    const order=this.order(db,r.orderId),pricing=order.pricing?.tickets;
    if(!pricing)throw new ConflictException('原乘客资格快照不完整');
    let children=0,adults=0;
    for(const row of db.prepare('SELECT id,passenger_id,body FROM bus_tickets WHERE order_id=?').all(r.orderId)){
      const line=pricing.find(l=>l.passengerId===row.passenger_id);if(!line)throw new ConflictException('原乘客资格快照不完整');
      const claim=db.prepare("SELECT c.refund_id,json_extract(r.body,'$.state') state FROM refund_ticket_claims c JOIN bus_refunds r ON r.id=c.refund_id WHERE c.ticket_id=?").get(row.id);
      const restoring=!claim||(claim.refund_id===r.id&&selected.some(l=>l.ticketId===row.id));
      const ticket=JSON.parse(String(row.body)) as BusTicket;
      if(ticket.ticketType==='CHILD_HALF'&&restoring)children++;
      if(eligibleCompanion(order,ticket)&&!db.prepare("SELECT 1 FROM ticket_restrictions WHERE ticket_id=? AND kind='CORRECTION_PENDING'").get(row.id)&&(restoring||['PENDING','COORDINATION','APPROVED'].includes(String(claim?.state))))adults++;
    }
    if(children && !adults)throw new ConflictException('陪同成人退款已执行或结果待核对，不能恢复无陪同儿童票，请联系客服协调');
    for(const l of selected){db.prepare("DELETE FROM ticket_restrictions WHERE ticket_id=? AND kind='REFUND_PENDING'").run(l.ticketId);db.prepare('DELETE FROM refund_ticket_claims WHERE ticket_id=? AND refund_id=?').run(l.ticketId,r.id);}
  }
  async execute(p:Principal,id:string,value:unknown){const actor=this.manager(p,'admin.refunds.execute'),data=obj(value);const r=this.catalog.transaction(db=>{const r=this.read(db,id);if(['PROCESSING','SUCCEEDED'].includes(r.state))return r;this.version(r,data.version);requireRebookingTarget(db,r.id);if(r.state!=='APPROVED')throw new ConflictException('须先由公司审核批准');requireRunningTrip(db,this.order(db,r.orderId).selection.tripId);this.assertClaims(db,r);const order=this.order(db,r.orderId);if(!this.coordinated(db,order))throw new ConflictException('陪同资格有变化，暂不可执行');
    if(r.lines.some(l=>!!db.prepare('SELECT 1 FROM ticket_funding WHERE ticket_id=?').get(l.ticketId))){r.intents=r.lines.flatMap(l=>{if(pendingTicketMoney(db,l.ticketId))throw new ConflictException('该票退差价尚未完成');const t=JSON.parse(String(db.prepare('SELECT body FROM bus_tickets WHERE id=?').get(l.ticketId)!.body)) as BusTicket;seedTicketFunding(db,order,t);return allocateTicketRefund(db,order,t,r.id,l.refundFen,'BUS',newestPaymentSources(db,t.id));});}
    if(r.intents?.length===0)r.intents=[r.intent];
    r.state='PROCESSING';r.executedBy=actor;this.save(db,r,actor,'EXECUTION_PREPARED');return r;});await this.reconcile(r);return this.detail(p,id);}
  private prepareSelf(db: DatabaseSync, r: BusRefund) {
    if (!r.selfService || !selfRefundEnabled() || r.state !== 'PENDING' || r.reviewedBy || r.executedBy) return;
    try {
      if (r.selfTargetId) {
        const target = this.order(db, r.selfTargetId, r.ownerId);
        if (target.status === 'SUBMITTED' || target.paymentStatus === 'CLOSED') return;
      }
      const order = this.order(db, r.orderId, r.ownerId);
      checkSelfRefund(db, r, order);
      this.assertClaims(db, r);
      if (!this.coordinated(db, order)) throw new ConflictException('剩余儿童陪同不足');
    } catch (error) {
      if (!(error instanceof ConflictException || error instanceof NotFoundException)) throw error;
      r.selfService = false;
      this.save(db, r, selfRefundActor, 'SELF_REFUND_MANUAL_REVIEW');
      return;
    }
    r.reviewReason = '本人申请，订单及票款规则校验通过';
    r.reviewedBy = selfRefundActor;
    r.executedBy = selfRefundActor;
    r.state = 'PROCESSING';
    this.save(db, r, selfRefundActor, 'SELF_REFUND_EXECUTION_PREPARED');
  }
  async recover(p:Principal,id:string){const r=this.catalog.transaction(db=>{const r=this.read(db,id);this.readable(p,r);this.prepareSelf(db,r);return r;});if(r.state==='PROCESSING')await this.reconcile(r);return this.detail(p,id);}
  async simulateSuccess(p:Principal,id:string){this.manager(p,'admin.refunds.execute');const r=this.catalog.transaction(db=>this.read(db,id));if(!['PROCESSING','SUCCEEDED'].includes(r.state))throw new ConflictException('请先执行退款');for(const intent of r.intents??[r.intent])await this.gateway.simulateSuccess(intent);await this.reconcile(r);return this.detail(p,id);}
  async settleSuspended(id:string){
    const r=this.catalog.transaction(db=>{const r=this.read(db,id);if(!tripSuspended(db,this.order(db,r.orderId).selection.tripId))throw new ConflictException('班次未停运');return r;});
    if(r.state==='PROCESSING')await this.reconcile(r);
  }
  private async reconcile(r:BusRefund){
    if(r.state==='SUCCEEDED')return;
    if(r.intents!==undefined){await this.reconcileParts(r);return;}
    try{let result=await this.gateway.query(r.intent);if(this.stopped)return;if(result.state==='ABSENT')result=await this.gateway.ensure(r.intent);if(this.stopped)return;
      this.catalog.transaction(db=>{const current=this.read(db,r.id);if(current.state==='SUCCEEDED'||current.state!=='PROCESSING')return;
        if(!this.gateway.matches(current.intent,result)){current.state='REVIEW';current.lastError='GATEWAY_MISMATCH';this.save(db,current,'refund-system','RESULT_REVIEW');return;}
        if(result.state!=='SUCCEEDED')return;
        if(!result.transactionId||!result.succeededAt||!Number.isFinite(Date.parse(result.succeededAt)))throw new ConflictException('退款成功凭证不完整');
        this.assertClaims(db,current);
        const total=Number(db.prepare('SELECT COALESCE(SUM(amount_fen),0) total FROM refund_receipts WHERE payment_id=?').get(current.intent.paymentId)!.total),paid=db.prepare('SELECT amount_fen FROM payment_receipts WHERE payment_id=?').get(current.intent.paymentId);
        if(!paid||total+current.amountFen>Number(paid.amount_fen))throw new ConflictException('退款回执超出收款');
        db.prepare('INSERT INTO refund_receipts VALUES(?,?,?,?,?)').run(current.id,result.transactionId,current.intent.paymentId,current.amountFen,JSON.stringify(result));
        for(const l of current.lines){if(suspensionOwnsTicket(db,l.ticketId))continue;holdTicket(db,l.ticketId,'REFUNDED','refund-system');db.prepare('INSERT INTO bus_ticket_releases VALUES(?,?,?,?)').run(l.ticketId,current.orderId,current.id,result.succeededAt);}
        current.state='SUCCEEDED';current.lastError=undefined;this.save(db,current,'refund-system','REFUND_SUCCEEDED');
        db.prepare('INSERT INTO bus_order_events(order_id,actor_id,action,created_at) VALUES(?,?,?,?)').run(current.orderId,'refund-system','LOCAL_REFUND_CONFIRMED',result.succeededAt);
      });
    }catch{if(!this.stopped)this.catalog.transaction(db=>{const current=this.read(db,r.id);if(current.state!=='PROCESSING')return;current.lastError='GATEWAY_OR_COMMIT_UNCERTAIN';db.prepare('UPDATE bus_refunds SET body=? WHERE id=?').run(JSON.stringify(current),current.id);});}
  }
  private async reconcileParts(input:BusRefund){
    try{
      for(const intent of input.intents!){let result=await this.gateway.query(intent);if(this.stopped)return;if(result.state==='ABSENT')result=await this.gateway.ensure(intent);if(this.stopped)return;
        this.catalog.transaction(db=>{const r=this.read(db,input.id);if(r.state!=='PROCESSING')return;if(!this.gateway.matches(intent,result)){r.state='REVIEW';r.lastError='GATEWAY_MISMATCH';this.save(db,r,'refund-system','RESULT_REVIEW');return;}if(result.state==='SUCCEEDED')commitMoneyRefund(db,result);});
      }
      this.catalog.transaction(db=>{const r=this.read(db,input.id);if(r.state!=='PROCESSING'||!r.intents!.every(i=>!!db.prepare('SELECT 1 FROM refund_receipts WHERE refund_id=?').get(i.id)))return;
        this.assertClaims(db,r);const at=new Date().toISOString();for(const l of r.lines){if(suspensionOwnsTicket(db,l.ticketId))continue;holdTicket(db,l.ticketId,'REFUNDED','refund-system');db.prepare('INSERT INTO bus_ticket_releases VALUES(?,?,?,?)').run(l.ticketId,r.orderId,r.id,at);}
        r.state='SUCCEEDED';r.lastError=undefined;this.save(db,r,'refund-system','REFUND_SUCCEEDED');db.prepare('INSERT INTO bus_order_events(order_id,actor_id,action,created_at) VALUES(?,?,?,?)').run(r.orderId,'refund-system','LOCAL_REFUND_CONFIRMED',at);
      });
    }catch{if(!this.stopped)this.catalog.transaction(db=>{const r=this.read(db,input.id);if(r.state==='PROCESSING'){r.lastError='GATEWAY_OR_COMMIT_UNCERTAIN';db.prepare('UPDATE bus_refunds SET body=? WHERE id=?').run(JSON.stringify(r),r.id);}});}
  }
  onModuleInit() {
    if (demoEnabled()&&process.env.REFUND_WORKER_ENABLED!=='false') {
      this.timer = setInterval(() => {
        if (this.running) return;
        this.running = this.sweep()
          .catch(() => reportWorkerFailure('bus-refunds'))
          .finally(() => { this.running = undefined; });
      }, 5000);
      this.timer.unref();
    }
  }
  async onModuleDestroy(){this.stopped=true;if(this.timer)clearInterval(this.timer);await this.running;}
  async sweep(){
    if(this.stopped||!demoEnabled())return;
    const rows=this.catalog.transaction(db=>{
      const query=db.prepare("SELECT rowid AS cursor,body FROM bus_refunds WHERE rowid>? AND (json_extract(body,'$.state')='PROCESSING' OR (json_extract(body,'$.state')='PENDING' AND json_extract(body,'$.selfService')=1)) ORDER BY rowid LIMIT 100");
      let batch=query.all(this.sweepCursor);
      if(!batch.length){this.sweepCursor=0;batch=query.all(0);}
      return batch;
    });
    for (const row of rows) {
      if (this.stopped) break;
      const r = this.catalog.transaction(db => {
        const current = this.read(db, (JSON.parse(String(row.body)) as BusRefund).id);
        this.prepareSelf(db, current);
        return current;
      });
      if (r.state === 'PROCESSING') await this.reconcile(r);
      this.sweepCursor = Number(row.cursor);
    }
  }
}
function orderPayment(order:BusOrder){if(!order.paymentId)throw new ConflictException('原交易不存在');return order.paymentId;}

