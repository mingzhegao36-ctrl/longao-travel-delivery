import { rebookingUnavailable } from './rebooking-policy.js';
import {ticketNotice} from './ticket-notices.js';
import {BadRequestException,ConflictException,ForbiddenException,Inject,Injectable,NotFoundException} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {CatalogService} from './catalog.service.js';
import {AuthService,demoEnabled} from './auth.service.js';
import type {Principal} from './access.js';
import {BusOrdersService,type BusOrder} from './bus-orders.service.js';
import {BusPaymentsService} from './bus-payments.service.js';
import {BusRefundsService} from './bus-refunds.service.js';
import {TravellersService} from './travellers.service.js';
import {canDisplayTickets} from './bus-tickets.js';
import {factHash} from './trip-change-links.js';

const RULE='REBOOK-NEW-PURCHASE-20261119-v1';
const notice='暂行办理方案：同线路、同上下车站，全部未退乘客一起办理；新票全额购买，原票按申请时普通退票费率原路退款，异常转人工，不自动抵扣差价、不另收改签服务费。申请后原票暂停核销，原座位待退款成功才释放；新票确认付款前不能执行原票退款。新票未付款且确认关闭后可撤回申请。每条订单链限完成一次，规则待集中确认。';
function input(v:unknown){if(!v||typeof v!=='object'||Array.isArray(v))throw new BadRequestException('请填写改签信息');return v as Record<string,unknown>;}
function key(v:unknown){if(typeof v!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(v))throw new BadRequestException('请求标识无效');return v;}
interface Rebooking {id:string;ownerId:string;sourceOrderId:string;targetOrderId:string;refundId:string;ruleVersion:string;createdAt:string;newFareFen:number;refundFen:number;feeFen:number;quoteToken:string}
@Injectable()
export class BusRebookingService {
 constructor(@Inject(CatalogService)private readonly catalog:CatalogService,@Inject(AuthService)private readonly auth:AuthService,@Inject(BusOrdersService)private readonly orders:BusOrdersService,@Inject(BusPaymentsService)private readonly pay:BusPaymentsService,@Inject(BusRefundsService)private readonly refunds:BusRefundsService,@Inject(TravellersService)private readonly people:TravellersService){}
 private user(p:Principal){const u=this.auth.demoUsers.get(p.identity.id);if(!demoEnabled()||!p.demo||p.role!=='USER'||!u?.enabled||!u.roles.includes('USER')||!u.permissions.includes('own.orders')||!u.permissions.includes('own.support'))throw new ForbiddenException('改签办理仅供有效本地用户使用');return u.id;}
 private init(db:DatabaseSync){db.exec('CREATE TABLE IF NOT EXISTS bus_rebookings(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,source_order_id TEXT NOT NULL,target_order_id TEXT NOT NULL UNIQUE,refund_id TEXT NOT NULL UNIQUE,request_key TEXT NOT NULL,payload_hash TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(owner_id,request_key))');}
 private order(db:DatabaseSync,id:string,owner:string):BusOrder{const row=db.prepare('SELECT body FROM bus_orders WHERE id=? AND owner_id=?').get(id,owner);if(!row)throw new NotFoundException('订单不存在');return JSON.parse(String(row.body));}
 private read(db:DatabaseSync,id:string,owner:string):Rebooking{this.init(db);const row=db.prepare('SELECT body FROM bus_rebookings WHERE id=? AND owner_id=?').get(id,owner);if(!row)throw new NotFoundException('改签记录不存在');return JSON.parse(String(row.body));}
 private view(db:DatabaseSync,r:Rebooking){const target=this.order(db,r.targetOrderId,r.ownerId),refund=JSON.parse(String(db.prepare('SELECT body FROM bus_refunds WHERE id=?').get(r.refundId)?.body||'null'));
  const paid=canDisplayTickets(db,target),closed=target.paymentStatus==='CLOSED'&&target.inventoryStatus==='RELEASED';
  const state=paid&&refund?.state==='SUCCEEDED'?'COMPLETED':closed&&refund?.state==='WITHDRAWN'?'CANCELLED':paid&&['PENDING','COORDINATION','APPROVED','PROCESSING'].includes(refund?.state)?'REFUND_PENDING':!paid&&!closed&&target.status==='SUBMITTED'&&['PENDING','COORDINATION'].includes(refund?.state)?'AWAITING_PAYMENT':'COORDINATION';
  const {ownerId,...body}=r;return {...body,state,targetOrderNo:target.orderNo,targetStatus:target.status,targetDepartureAt:target.selection.departureAt,refundState:refund?.state||'UNKNOWN',canCancel:!paid&&['PENDING','COORDINATION'].includes(refund?.state),notice,mode:'LOCAL_SIMULATION'};
 }
 private source(db:DatabaseSync,p:Principal,id:string){const owner=this.user(p);this.init(db);const o=this.order(db,id,owner);
  if(!canDisplayTickets(db,o))throw new ConflictException('仅已核对收款及座位的车票可办理');
  if(db.prepare('SELECT 1 FROM bus_rebookings WHERE target_order_id=?').get(id))throw new ConflictException('此订单已属于一次改签链，后续变更请联系客服');
  for(const row of db.prepare('SELECT body FROM bus_rebookings WHERE source_order_id=?').all(id))if(this.view(db,JSON.parse(String(row.body))).state!=='CANCELLED')throw new ConflictException('已有改签记录，请先查询原办理结果');
  const tickets=db.prepare('SELECT id,body FROM bus_tickets WHERE order_id=? ORDER BY id').all(id).filter(t=>!db.prepare('SELECT 1 FROM bus_ticket_releases WHERE ticket_id=?').get(t.id));
  if(!tickets.length)throw new ConflictException('没有可改签的有效票券');
  const saved=this.people.list(owner).travellers,refs=tickets.map(t=>{const b=JSON.parse(String(t.body)),current=saved.find(x=>x.id===b.passengerId);if(!current)throw new ConflictException('请先补齐原乘客的常用资料');return {id:current.id,version:current.version};});
  const resolved=this.people.resolveForOrder(db,owner,refs);
  for(const t of tickets){const b=JSON.parse(String(t.body)),row=db.prepare("SELECT body FROM ticket_corrections WHERE ticket_id=? AND json_extract(body,'$.state')='APPLIED' ORDER BY rowid DESC LIMIT 1").get(t.id),source=row?JSON.parse(String(row.body)).proposed:o.passengers.find(x=>'id' in x&&x.id===b.passengerId),current=resolved.find(x=>x.id===b.passengerId);
   if(!source||!current||['name','documentType','documentNumber','birthDate'].some(k=>(source as any)[k]!==(current as any)[k]))throw new ConflictException('常用资料与当前有效票券不一致，请先由客服核对同人资料');
  }
  const ticketIds=tickets.map(t=>String(t.id)),refund=this.refunds.quote(p,id,{ticketIds});return {o,refs,ticketIds,refund};
 }
 context(p: Principal, id: string) {
    const owner = this.user(p);
    return this.catalog.transaction(db => {
      this.init(db);
      this.order(db, id, owner);
      const records = db.prepare(
        'SELECT body FROM bus_rebookings WHERE source_order_id=? OR target_order_id=? ORDER BY rowid DESC',
      ).all(id, id).map(row => this.view(db, JSON.parse(String(row.body))));
      return { records, candidates: [], unavailable: rebookingUnavailable,
        notice: rebookingUnavailable, ruleVersion: RULE };
    });
  }
 quote(_p: Principal, _id: string, _value: unknown): never {
    throw new ConflictException(rebookingUnavailable);
  }
 create(_p: Principal, _id: string, _value: unknown): never {
    throw new ConflictException(rebookingUnavailable);
  }
 result(p:Principal,requestKey:string){const owner=this.user(p);key(requestKey);return this.catalog.transaction(db=>{this.init(db);const row=db.prepare('SELECT body FROM bus_rebookings WHERE owner_id=? AND request_key=?').get(owner,requestKey);return {record:row?this.view(db,JSON.parse(String(row.body))):null};});}
 detail(p:Principal,id:string){const owner=this.user(p);return this.catalog.transaction(db=>this.view(db,this.read(db,id,owner)));}
 async recover(p:Principal,id:string,cancel=false){const owner=this.user(p),r=this.catalog.transaction(db=>{const r=this.read(db,id,owner);if(cancel&&!this.view(db,r).canCancel)throw new ConflictException('新票已付款或原退款已执行，请联系客服核对');return r;});
  if(cancel)await this.pay.cancel(owner,r.targetOrderId);else await this.pay.recover(owner,r.targetOrderId);
  await this.refunds.recover(p,r.refundId);
  this.catalog.transaction(db=>{const target=this.order(db,r.targetOrderId,owner),refund=this.refunds.detail(p,r.refundId).refund;if(target.paymentStatus==='CLOSED'&&target.inventoryStatus==='RELEASED'&&['PENDING','COORDINATION'].includes(refund.state))this.refunds.withdraw(p,r.refundId,{version:refund.version});});
  return this.detail(p,id);
 }
}
