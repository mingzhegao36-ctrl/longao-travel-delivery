import { requireRunningTrip } from './trip-suspension.js';
import {BadRequestException,ConflictException,ForbiddenException,Inject,Injectable,NotFoundException} from '@nestjs/common';
import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {AuthService,demoEnabled} from './auth.service.js';
import {CatalogService,type Trip} from './catalog.service.js';
import type {Identity,Principal,Role} from './access.js';
import {canDisplayTickets,eligibleCompanion,type BusTicket} from './bus-tickets.js';
import type {BusOrder} from './bus-orders.service.js';

interface Plan {version:number;merchantId:string;driver:{id:string};routeName:string;stops:{stationId:string;name:string;departureAt:string}[]}
interface Grant {tripId:string;userId:string;role:Role;version:number;enabled:boolean;planVersion:number;stationIds:string[];reason:string;updatedAt:string}
interface Receipt {ticketId:string;tripId:string;stationId:string;actorId:string;role:Role;checkedAt:string;grantVersion:number;planVersion:number;mode:'LOCAL_SIMULATION'}
function obj(value:unknown){if(!value||typeof value!=='object'||Array.isArray(value))throw new BadRequestException('请提交有效表单');return value as Record<string,unknown>;}
function str(value:unknown,label:string,max=100){if(typeof value!=='string'||!value.trim()||value.trim().length>max||/[\u0000-\u001f\u007f]/.test(value))throw new BadRequestException(label+'无效');return value.trim();}
function key(value:unknown){const k=str(value,'请求标识',80);if(!/^[a-zA-Z0-9_-]{16,80}$/.test(k))throw new BadRequestException('请求标识无效');return k;}
function hash(value:unknown){return createHash('sha256').update(JSON.stringify(value)).digest('hex');}
const prefix='LONGAO:LOCAL:TICKET:1:';

@Injectable()
export class CheckinService {
  constructor(@Inject(CatalogService) private readonly catalog:CatalogService,@Inject(AuthService) private readonly auth:AuthService){}
  private identity(p:Principal){
    const u=this.auth.demoUsers.get(p.identity.id);
    if(!demoEnabled()||!p.demo||!u?.enabled||!u.roles.includes(p.role))throw new ForbiddenException('核销仅供有效本地演示身份使用');return u;
  }
  private manager(p:Principal){const u=this.identity(p);if(p.role!=='ADMIN'||!u.permissions.includes('admin.checkin.manage'))throw new ForbiddenException('当前账号无班次核销授权管理权限');return u;}
  private staff(u:Identity,role:Role){return u.enabled&&u.roles.includes(role)&&((role==='DRIVER'&&!!u.driverId&&u.permissions.includes('driver.tasks'))||(['ADMIN','MERCHANT'].includes(role)&&u.permissions.includes('station.checkin')&&(role!=='MERCHANT'||(!!u.merchantId&&u.merchantApproved===true))));}
  private plan(db:DatabaseSync,id:string):Plan {const row=db.prepare('SELECT body FROM dispatch_plans WHERE trip_id=?').get(id);if(!row)throw new NotFoundException('班次尚无调度安排');return JSON.parse(String(row.body));}
  private matching(u:Identity,role:Role,plan:Plan){return this.staff(u,role)&&(role!=='DRIVER'||u.driverId===plan.driver.id)&&(role!=='MERCHANT'||u.merchantId===plan.merchantId);}
  private readGrant(db:DatabaseSync,tripId:string,userId:string,role:Role):Grant|undefined {const r=db.prepare('SELECT body FROM checkin_grants WHERE trip_id=? AND user_id=? AND role=?').get(tripId,userId,role);return r?JSON.parse(String(r.body)):undefined;}
  private authorized(db:DatabaseSync,p:Principal,tripId:string,stationId?:string){
    requireRunningTrip(db,tripId);
    const u=this.identity(p),plan=this.plan(db,tripId),g=this.readGrant(db,tripId,u.id,p.role);
    if(!g?.enabled||g.planVersion!==plan.version||!this.matching(u,p.role,plan)||(stationId&&!g.stationIds.includes(stationId)))throw new ForbiddenException('未获当前班次或上车站核销授权，或授权已撤销/改派失效');
    return {g,plan,u};
  }
  board(p:Principal){
    const u=this.identity(p),manage=p.role==='ADMIN'&&u.permissions.includes('admin.checkin.manage');
    if(!manage&&!this.staff(u,p.role))throw new ForbiddenException('当前身份无核销工作台权限');
    return this.catalog.transaction(db=>{
      const plans=db.prepare('SELECT trip_id,body FROM dispatch_plans ORDER BY start_at DESC').all().map(r=>({tripId:String(r.trip_id),plan:JSON.parse(String(r.body)) as Plan}));
      const trips=plans.flatMap(({tripId,plan})=>{
        const grant=this.readGrant(db,tripId,u.id,p.role),eligible=!!grant?.enabled&&grant.planVersion===plan.version&&this.matching(u,p.role,plan);
        if(!manage&&!eligible)return [];
        return [{id:tripId,routeName:plan.routeName,planVersion:plan.version,stops:plan.stops.filter((s,i)=>i<plan.stops.length-1&&(manage||grant!.stationIds.includes(s.stationId))),canCheckIn:eligible,
          grants:manage?db.prepare('SELECT body FROM checkin_grants WHERE trip_id=?').all(tripId).map(r=>{const g=JSON.parse(String(r.body)) as Grant;const target=this.auth.demoUsers.get(g.userId);return {...g,name:target?.name||g.userId,stationNames:g.stationIds.map(id=>plan.stops.find(s=>s.stationId===id)?.name||id),effective:!!target&&g.enabled&&g.planVersion===plan.version&&this.matching(target,g.role,plan)};}):[]}];
      });
      const people=manage?[...this.auth.demoUsers.values()].flatMap(person=>person.roles.filter(role=>this.staff(person,role)).map(role=>({id:person.id,name:person.name,role}))):[];
      return {actorId:u.id,role:p.role,manage,trips,people,dataMode:'local-persisted-demo'};
    });
  }
  grant(p:Principal,tripId:string,value:unknown){
    this.manager(p);const data=obj(value),userId=str(data.userId,'工作人员'),role=str(data.role,'角色') as Role,reason=str(data.reason,'授权或撤销原因',200);
    if(!['DRIVER','ADMIN','MERCHANT'].includes(role)||typeof data.enabled!=='boolean')throw new BadRequestException('角色或授权状态无效');
    return this.catalog.transaction(db=>{
      const plan=this.plan(db,tripId),before=this.readGrant(db,tripId,userId,role);
      if(data.version!==(before?.version||0)||data.planVersion!==plan.version)throw new ConflictException('授权或安排已变化，请刷新后重试');
      let stationIds=before?.stationIds||[];
      if(data.enabled){
        const target=this.auth.demoUsers.get(userId);if(!target||!this.matching(target,role,plan))throw new ForbiddenException('只能授权当前任务司机或有效站点工作人员；商家人员须属于当前承运商');
        if(!Array.isArray(data.stationIds)||!data.stationIds.length||data.stationIds.some(s=>typeof s!=='string'||!plan.stops.slice(0,-1).some(stop=>stop.stationId===s)))throw new BadRequestException('请选择该班次有效上车站');
        stationIds=[...new Set(data.stationIds as string[])].sort();
      }else if(!before)throw new NotFoundException('授权不存在');
      const g:Grant={tripId,userId,role,version:(before?.version||0)+1,enabled:data.enabled===true,planVersion:plan.version,stationIds,reason,updatedAt:new Date().toISOString()};
      db.prepare('INSERT INTO checkin_grants VALUES(?,?,?,?) ON CONFLICT(trip_id,user_id,role) DO UPDATE SET body=excluded.body').run(tripId,userId,role,JSON.stringify(g));
      db.prepare('INSERT INTO checkin_grant_events(trip_id,actor_id,before_json,after_json,created_at) VALUES(?,?,?,?,?)').run(tripId,p.identity.id,before?JSON.stringify(before):null,JSON.stringify(g),g.updatedAt);
      return g;
    });
  }
  private ticket(db:DatabaseSync,tripId:string,stationId:string,code:unknown){
    const raw=str(code,'票码',100);if(!new RegExp('^'+prefix+'[a-f0-9]{64}$').test(raw))throw new BadRequestException('不是本项目本地模拟乘车码');
    const row=db.prepare('SELECT body FROM bus_tickets WHERE token=?').get(raw.slice(prefix.length));
    if(!row)throw new NotFoundException('票券不存在');const ticket=JSON.parse(String(row.body)) as BusTicket;
    if(ticket.tripId!==tripId||ticket.fromId!==stationId)throw new ConflictException('票券不属于当前班次或当前上车站');
    const stored=db.prepare('SELECT body FROM bus_orders WHERE id=?').get(ticket.orderId);if(!stored)throw new ConflictException('订单信息不完整');
    const order=JSON.parse(String(stored.body)) as BusOrder;
    if(!canDisplayTickets(db,order)||db.prepare('SELECT 1 FROM ticket_restrictions WHERE ticket_id=?').get(ticket.id))throw new ConflictException('票券未满足付款、库存或售后状态要求');
    if(db.prepare('SELECT 1 FROM bus_checkins WHERE ticket_id=?').get(ticket.id))throw new ConflictException('该票已核销，请核对原记录');
    if(ticket.ticketType==='CHILD_HALF'){
      const available=db.prepare('SELECT body FROM bus_tickets t WHERE order_id=? AND NOT EXISTS (SELECT 1 FROM ticket_restrictions r WHERE r.ticket_id=t.id)').all(order.id).map(r=>JSON.parse(String(r.body)) as BusTicket);
      const adults=available.filter(t=>eligibleCompanion(order,t)).length;
      if(available.filter(t=>t.ticketType==='CHILD_HALF').length && !adults)throw new ConflictException('陪同成人正在售后或人数不足，请先由客服协调，暂不可核销儿童票');
    }
    const tripRow=db.prepare("SELECT body FROM catalog_items WHERE kind='trips' AND id=?").get(tripId);const trip=tripRow?JSON.parse(String(tripRow.body)) as Trip:undefined;
    const route=trip&&db.prepare("SELECT body FROM catalog_items WHERE kind='routes' AND id=?").get(trip.routeId);
    const station=db.prepare("SELECT body FROM catalog_items WHERE kind='stations' AND id=?").get(stationId);
    if(!trip?.enabled||!route||!JSON.parse(String(route.body)).enabled||!station||!JSON.parse(String(station.body)).enabled)throw new ConflictException('班次、线路或站点已停用');
    const stop=trip.stopTimes?.find(s=>s.stationId===stationId);
    if(!stop||Date.parse(stop.departureAt)!==Date.parse(order.selection.departureAt))throw new ConflictException('上车时刻已变化，请先由运营核对');
    const end=Date.parse(order.selection.departureAt),day=new Date(end+28800000).toISOString().slice(0,10),start=Date.parse(day+'T00:00:00+08:00');
    if(Date.now()<start||Date.now()>=end)throw new ConflictException('仅在乘客上车站发车当天 00:00 至发车前允许核销');
    return {ticket,order};
  }
  inspect(p:Principal,tripId:string,value:unknown){const data=obj(value),stationId=str(data.stationId,'上车站');return this.catalog.transaction(db=>{
    const {g,plan}=this.authorized(db,p,tripId,stationId),{ticket,order}=this.ticket(db,tripId,stationId,data.code);
    return {ticketId:ticket.id,nameMasked:Array.from(ticket.name)[0]+'**',ticketType:ticket.ticketType,fromName:order.selection.from.name,toName:order.selection.to.name,departureAt:order.selection.departureAt,grantVersion:g.version,planVersion:plan.version};
  });}
  checkIn(p:Principal,tripId:string,value:unknown){const data=obj(value),stationId=str(data.stationId,'上车站'),requestKey=key(data.requestKey),code=str(data.code,'票码',100);
    const payloadHash=hash({tripId,stationId,code,grantVersion:data.grantVersion,planVersion:data.planVersion});
    return this.catalog.transaction(db=>{
      const {g,plan}=this.authorized(db,p,tripId,stationId);
      const prior=db.prepare('SELECT payload_hash,body,role FROM checkin_requests WHERE actor_id=? AND request_key=?').get(p.identity.id,requestKey);
      if(prior){if(prior.payload_hash!==payloadHash||prior.role!==p.role)throw new ConflictException('请求标识已用于不同核销内容');return {...JSON.parse(String(prior.body)),replayed:true};}
      if(data.grantVersion!==g.version||data.planVersion!==plan.version)throw new ConflictException('授权或班次安排已更新，请重新验票');
      const {ticket}=this.ticket(db,tripId,stationId,code);
      const receipt:Receipt={ticketId:ticket.id,tripId,stationId,actorId:p.identity.id,role:p.role,checkedAt:new Date(Date.now()).toISOString(),grantVersion:g.version,planVersion:plan.version,mode:'LOCAL_SIMULATION'};
      db.prepare('INSERT INTO bus_checkins(ticket_id,trip_id,body) VALUES(?,?,?)').run(ticket.id,tripId,JSON.stringify(receipt));
      db.prepare('INSERT INTO checkin_requests VALUES(?,?,?,?,?,?)').run(p.identity.id,requestKey,p.role,tripId,payloadHash,JSON.stringify(receipt));
      db.prepare('INSERT INTO bus_order_events(order_id,actor_id,action,created_at) VALUES(?,?,?,?)').run(ticket.orderId,p.identity.id,'LOCAL_TICKET_CHECKED_IN',receipt.checkedAt);
      return {...receipt,replayed:false};
    });
  }
  result(p:Principal,tripId:string,requestKey:string){key(requestKey);return this.catalog.transaction(db=>{
    const {g}=this.authorized(db,p,tripId);
    const row=db.prepare('SELECT body FROM checkin_requests WHERE actor_id=? AND role=? AND trip_id=? AND request_key=?').get(p.identity.id,p.role,tripId,requestKey);
    if(!row)return {receipt:null};const receipt=JSON.parse(String(row.body)) as Receipt;
    if(!g.stationIds.includes(receipt.stationId))throw new ForbiddenException('该站授权已撤销');return {receipt};
  });}
  history(p:Principal,tripId:string){return this.catalog.transaction(db=>{
    const u=this.identity(p),manage=p.role==='ADMIN'&&u.permissions.includes('admin.checkin.manage');const g=manage?null:this.authorized(db,p,tripId).g;if(manage)this.plan(db,tripId);
    return {receipts:db.prepare('SELECT body FROM bus_checkins WHERE trip_id=? ORDER BY rowid DESC').all(tripId).map(r=>JSON.parse(String(r.body)) as Receipt).filter(r=>manage||(r.actorId===u.id&&r.role===p.role&&g!.stationIds.includes(r.stationId))),
      events:manage?db.prepare('SELECT actor_id,before_json,after_json,created_at FROM checkin_grant_events WHERE trip_id=? ORDER BY seq DESC').all(tripId):[]};
  });}
}
