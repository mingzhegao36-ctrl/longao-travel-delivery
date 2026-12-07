import { requireRunningTrip } from './trip-suspension.js';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AuthService, demoEnabled } from './auth.service.js';
import { CatalogService, type Trip, type Route, type Station } from './catalog.service.js';
import { canUse, modules, type Principal } from './access.js';
import { requireOperatingMerchant, merchantStatus } from './operations-policy.js';

type Kind = 'vehicles' | 'drivers';
interface Block { startAt: string; endAt: string; reason: string }
interface Resource { id: string; version: number; merchantId: string; name: string; enabled: boolean; plate?: string; seats?: number; unavailable: Block[] }
interface Config { tripId: string; version: number; mode: 'PLATFORM_LATER' | 'PREASSIGNED'; merchantId: string | null }
interface Plan {
  tripId: string; version: number; status: 'PLANNED' | 'SUSPENDED'; merchantId: string; merchantName: string; mode: Config['mode'];
  vehicle: Resource; driver: Resource; startAt: string; endAt: string; reason: string; updatedAt: string;
  trip: Trip; routeName: string; stops: {stationId: string;name: string;arrivalAt: string;departureAt: string}[];
}
function text(value: unknown, label: string, max=200): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length>max || /[\u0000-\u001f\u007f]/.test(value)) throw new BadRequestException(`${label}须填写且不超过 ${max} 字`);
  return value.trim();
}
function input(value: unknown) { if (!value || typeof value!=='object' || Array.isArray(value)) throw new BadRequestException('请提交有效表单'); return value as Record<string,unknown>; }
function date(value: unknown): string {
  const s=text(value,'北京时间',25);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+08:00$/.test(s) || !Number.isFinite(Date.parse(s)) || new Date(Date.parse(s)+28800000).toISOString().slice(0,19)!==s.slice(0,19)) throw new BadRequestException('请输入有效北京时间，精确到分钟');
  return new Date(s).toISOString();
}
function version(actual: number, supplied: unknown) { if (supplied!==actual) throw new ConflictException('数据已变化，请刷新核对后再操作'); }
function key(value: unknown) { const k=text(value,'请求标识',80); if(!/^[A-Za-z0-9_-]{16,80}$/.test(k))throw new BadRequestException('请求标识无效'); return k; }
function overlaps(a: string,b: string,c: string,d: string) { return a<=d && b>=c; }

@Injectable()
export class DispatchService {
  constructor(@Inject(CatalogService) private readonly catalog: CatalogService, @Inject(AuthService) private readonly auth: AuthService) {}
  private allowed(p: Principal, write=false) {
    if(!demoEnabled() || !p.demo)throw new ForbiddenException('调度目前仅在本地开发环境开放');
    const name=write?'dispatch':p.role==='ADMIN'?'dispatch':p.role==='DRIVER'?'tasks':'merchant-dispatch';
    const current=this.auth.demoUsers.get(p.identity.id);if(!current?.enabled)throw new ForbiddenException('账号已停用');let approval=current.merchantApproved;
    if(p.role==='MERCHANT'&&current.merchantId){const state=this.catalog.transaction(db=>merchantStatus(db,current.merchantId!));if(state)approval=['APPROVED','SUSPENDED'].includes(state);}
    if(!canUse({...p,identity:{...current,merchantApproved:approval}},modules.find(m=>m.key===name)!))throw new ForbiddenException('当前身份无调度或任务权限');
  }
  private merchant(db:DatabaseSync,id: string) {
    const state=requireOperatingMerchant(db,id),found=[...this.auth.demoUsers.values()].find(u=>u.merchantId===id && u.enabled && (state==='APPROVED'||u.merchantApproved) && u.roles.includes('MERCHANT'));
    if(!found)throw new ConflictException('承运商未审核通过或已停用');return found;
  }
  private resource(db:DatabaseSync,kind:Kind,id:string):Resource {
    const row=db.prepare('SELECT body FROM dispatch_resources WHERE kind=? AND id=?').get(kind,id);
    if(!row)throw new NotFoundException('资源不存在');return JSON.parse(String(row.body));
  }
  private item<T>(db:DatabaseSync,kind:string,id:string):T {
    const row=db.prepare('SELECT body FROM catalog_items WHERE kind=? AND id=?').get(kind,id);
    if(!row)throw new NotFoundException('班次或线路不存在');return JSON.parse(String(row.body));
  }
  private plan(db:DatabaseSync,id:string):Plan|undefined { const r=db.prepare('SELECT body FROM dispatch_plans WHERE trip_id=?').get(id);return r?JSON.parse(String(r.body)):undefined; }
  private audit(db:DatabaseSync,kind:string,id:string,p:Principal,before:unknown,after:unknown) {
    db.prepare('INSERT INTO dispatch_events(kind,item_id,actor_id,before_json,after_json,created_at) VALUES(?,?,?,?,?,?)').run(kind,id,p.identity.id,before?JSON.stringify(before):null,JSON.stringify(after),new Date().toISOString());
  }
  private visible(p:Principal,plan:Plan) { return p.role==='ADMIN'||(p.role==='MERCHANT'&&p.identity.merchantId===plan.merchantId)||(p.role==='DRIVER'&&p.identity.driverId===plan.driver.id); }
  private publicPlan(plan:Plan) {
    // No passenger/contact/payment details, downtime reasons or internal change reasons.
    const { reason,trip,vehicle,driver,...rest }=plan;
    return {...rest,vehicle:{id:vehicle.id,name:vehicle.name,plate:vehicle.plate,seats:vehicle.seats},driver:{id:driver.id,name:driver.name}};
  }
  board(p:Principal) {
    this.allowed(p);
    return this.catalog.transaction(db=>{
      const plans=db.prepare('SELECT body FROM dispatch_plans ORDER BY start_at DESC').all().map(r=>JSON.parse(String(r.body)) as Plan).filter(plan=>this.visible(p,plan));
      if(p.role!=='ADMIN')return {role:p.role,plans:plans.map(plan=>this.publicPlan(plan)),dataMode:'local-persisted-demo'};
      return {role:p.role,plans,resources:db.prepare('SELECT kind,body FROM dispatch_resources').all().map(r=>({kind:r.kind,...JSON.parse(String(r.body))})),
        configs:db.prepare('SELECT body FROM dispatch_configs').all().map(r=>JSON.parse(String(r.body))),
        trips:this.catalog.overview().trips,routes:this.catalog.overview().routes,
        merchants:[...this.auth.demoUsers.values()].filter(u=>{if(!u.roles.includes('MERCHANT')||!u.enabled||!u.merchantId)return false;try{this.merchant(db,u.merchantId);return true;}catch{return false;}}).map(u=>({id:u.merchantId!,name:u.name})),
        drivers:[...this.auth.demoUsers.values()].filter(u=>u.roles.includes('DRIVER')&&u.enabled&&u.driverId&&u.permissions.includes('driver.tasks')).map(u=>({id:u.driverId!,name:u.name})),dataMode:'local-persisted-demo'};
    });
  }
  detail(p:Principal,id:string) {
    this.allowed(p);return this.catalog.transaction(db=>{
      const plan=this.plan(db,id);if(!plan||!this.visible(p,plan))throw new NotFoundException('任务不存在或已改派');
      const reports=db.prepare('SELECT body FROM dispatch_reports WHERE trip_id=? ORDER BY rowid DESC').all(id).map(r=>JSON.parse(String(r.body)))
        .filter(r=>p.role==='ADMIN'||(p.role==='MERCHANT'&&r.merchantId===p.identity.merchantId)||(p.role==='DRIVER'&&r.driverId===p.identity.driverId&&r.planVersion===plan.version));
      return {plan:p.role==='ADMIN'?plan:this.publicPlan(plan),reports,history:p.role==='ADMIN'?db.prepare("SELECT actor_id,before_json,after_json,created_at FROM dispatch_events WHERE kind='plan' AND item_id=? ORDER BY seq DESC").all(id):[],dataMode:'local-persisted-demo'};
    });
  }
  saveResource(p:Principal,kindValue:string,id:string|undefined,value:unknown) {
    this.allowed(p,true);if(!['vehicles','drivers'].includes(kindValue))throw new BadRequestException('资源类型无效');const kind=kindValue as Kind,data=input(value);
    return this.catalog.transaction(db=>{
      const before=id?this.resource(db,kind,id):undefined;version(before?.version||0,data.version);
      const merchantId=text(data.merchantId,'所属商家',80);this.merchant(db,merchantId);
      if(typeof data.enabled!=='boolean')throw new BadRequestException('请选择启用状态');
      if(!Array.isArray(data.unavailable)||data.unavailable.length>30)throw new BadRequestException('不可用时段须为不超过 30 条的列表');
      const unavailable=data.unavailable.map(v=>{const b=input(v),startAt=date(b.startAt),endAt=date(b.endAt);if(startAt>=endAt)throw new BadRequestException('不可用结束须晚于开始');return {startAt,endAt,reason:text(b.reason,'不可用原因')};});
      let resource:Resource;
      if(kind==='drivers') {
        const driverId=id||text(data.driverId,'司机账号',80),account=[...this.auth.demoUsers.values()].find(u=>u.driverId===driverId&&u.enabled&&u.roles.includes('DRIVER')&&u.permissions.includes('driver.tasks'));
        if(!account)throw new BadRequestException('请选择有效司机账号');
        if(!before&&db.prepare("SELECT 1 FROM dispatch_resources WHERE kind='drivers' AND id=?").get(driverId))throw new ConflictException('司机已登记，请编辑原资源');
        resource={id:driverId,version:(before?.version||0)+1,merchantId,name:account.name,enabled:data.enabled,unavailable};
      }else{
        const plate=text(data.plate,'车牌或演示编号',16).toUpperCase();
        if(!Number.isSafeInteger(data.seats)||Number(data.seats)<1||Number(data.seats)>200)throw new BadRequestException('乘客座位数须为 1 至 200 的整数');
        if(db.prepare("SELECT id FROM dispatch_resources WHERE kind='vehicles' AND json_extract(body,'$.plate')=? AND id<>?").get(plate,id||''))throw new ConflictException('车辆编号已登记');
        resource={id:id||randomUUID(),version:(before?.version||0)+1,merchantId,name:text(data.name,'车辆名称',60),plate,seats:Number(data.seats),enabled:data.enabled,unavailable};
      }
      const linked=db.prepare(kind==='vehicles'?"SELECT body FROM ops_resources WHERE kind='VEHICLE' AND (json_extract(body,'$.dispatchVehicleId')=? OR json_extract(body,'$.plate')=?)":"SELECT body FROM ops_resources WHERE kind='DRIVER' AND json_extract(body,'$.accountDriverId')=?").all(...(kind==='vehicles'?[resource.id,resource.plate!]:[resource.id])).map(r=>JSON.parse(String(r.body)));
      for(const other of linked){
        if(other.merchantId!==merchantId||(kind==='vehicles'&&(other.plate!==resource.plate||(other.dispatchVehicleId&&other.dispatchVehicleId!==resource.id))))throw new ConflictException('跨业务资源归属或车辆绑定不一致');
        const holds=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='commerce_reservations'").get()?db.prepare("SELECT * FROM commerce_reservations WHERE state<>'RELEASED' AND (vehicle_id=? OR driver_id=?)").all(other.id,other.id):[];
        if(holds.length&&(!resource.enabled||before?.merchantId!==merchantId||(kind==='vehicles'&&resource.seats!<(before?.seats||resource.seats!))||unavailable.some(b=>holds.some(h=>overlaps(b.startAt,b.endAt,String(h.start_at),String(h.end_at))))))throw new ConflictException('关联资源仍有三业务订单，不可改变可兑现能力');
        if(kind==='vehicles'&&!other.dispatchVehicleId){if(before||holds.length)throw new ConflictException('同车牌商家资源须先核对占用并关联原车辆');other.dispatchVehicleId=resource.id;other.version++;other.updatedAt=new Date().toISOString();db.prepare('UPDATE ops_resources SET body=? WHERE id=?').run(JSON.stringify(other),other.id);db.prepare('INSERT INTO ops_events(actor_id,action,item_id,body,created_at) VALUES(?,?,?,?,?)').run(p.identity.id,'CROSS_BUSINESS_VEHICLE_BOUND',other.id,JSON.stringify({dispatchVehicleId:resource.id,version:other.version}),other.updatedAt);}
      }
      const field=kind==='vehicles'?'vehicle_id':'driver_id';
      const plans=db.prepare(`SELECT body FROM dispatch_plans WHERE ${field}=? AND json_extract(body,'$.status')<>'SUSPENDED' AND end_at>=?`).all(resource.id,new Date().toISOString()).map(r=>JSON.parse(String(r.body)) as Plan);
      if(plans.length&&(!resource.enabled||before?.merchantId!==resource.merchantId||(kind==='vehicles'&&before?.plate!==resource.plate)))throw new ConflictException('资源仍有未结束安排，不可停用、变更归属或车辆编号');
      for(const plan of plans){
        if(unavailable.some(b=>overlaps(b.startAt,b.endAt,plan.startAt,plan.endAt)))throw new ConflictException('不可用时段与已安排任务冲突，请先处理调度');
        if(kind==='vehicles'&&resource.seats!<this.item<Trip>(db,'trips',plan.tripId).capacity)throw new ConflictException('座位数不能低于已安排班次容量');
      }
      db.prepare('INSERT INTO dispatch_resources VALUES(?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET merchant_id=excluded.merchant_id,body=excluded.body').run(kind,resource.id,merchantId,JSON.stringify(resource));
      this.audit(db,kind,resource.id,p,before,resource);return resource;
    });
  }
  configure(p:Principal,id:string,value:unknown) {
    this.allowed(p,true);const data=input(value);
    return this.catalog.transaction(db=>{
      this.item<Trip>(db,'trips',id);const row=db.prepare('SELECT body FROM dispatch_configs WHERE trip_id=?').get(id);const before:Config|undefined=row?JSON.parse(String(row.body)):undefined;
      version(before?.version||0,data.version);
      if(this.plan(db,id))throw new ConflictException('已有调度计划，承运模式修改需专门流程');
      if(!['PREASSIGNED','PLATFORM_LATER'].includes(String(data.mode)))throw new BadRequestException('请选择承运模式');
      const merchantId=data.mode==='PREASSIGNED'?text(data.merchantId,'售前承运商',80):null;if(merchantId)this.merchant(db,merchantId);
      const ordered=!!db.prepare("SELECT 1 FROM bus_orders WHERE json_extract(body,'$.selection.tripId')=? LIMIT 1").get(id);
      if(ordered&&((!before&&data.mode==='PREASSIGNED')||(before&&(before.mode!==data.mode||before.merchantId!==merchantId))))throw new ConflictException('班次已有订单，不能补写售前承运或改变承运模式');
      const config:Config={tripId:id,version:(before?.version||0)+1,mode:data.mode as Config['mode'],merchantId};
      db.prepare('INSERT INTO dispatch_configs VALUES(?,?) ON CONFLICT(trip_id) DO UPDATE SET body=excluded.body').run(id,JSON.stringify(config));this.audit(db,'config',id,p,before,config);return config;
    });
  }
  assign(p:Principal,id:string,value:unknown) {
    this.allowed(p,true);const data=input(value),requestKey=key(data.requestKey);
    const canonical={tripId:id,version:data.version,tripVersion:data.tripVersion,configVersion:data.configVersion,vehicleId:text(data.vehicleId,'车辆',80),vehicleVersion:data.vehicleVersion,driverId:text(data.driverId,'司机',80),driverVersion:data.driverVersion,startAt:date(data.startAt),endAt:date(data.endAt),reason:text(data.reason,'安排或改派说明')};
    const hash=createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
    return this.catalog.transaction(db=>{
      const old=db.prepare('SELECT * FROM dispatch_requests WHERE actor_id=? AND request_key=?').get(p.identity.id,requestKey);
      if(old){if(old.payload_hash!==hash)throw new ConflictException('请求标识已用于不同内容');return {plan:this.plan(db,id),appliedVersion:old.version,replayed:true};}
      const before=this.plan(db,id);version(before?.version||0,data.version);
      if(before&&Date.parse(before.startAt)<=Date.now())throw new ConflictException('已进入安排时段，运行中改派规则待落实，不可直接覆盖');
      requireRunningTrip(db,id);const trip=this.item<Trip>(db,'trips',id);version(trip.version,data.tripVersion);
      const route=this.item<Route>(db,'routes',trip.routeId);
      if(!trip.enabled||!route.enabled||!trip.stopTimes||Date.parse(trip.departureAt)<=Date.now())throw new ConflictException('请选择已启用且时刻完整的未来班次');
      const stops=trip.stopTimes.map(s=>{const station=this.item<Station>(db,'stations',s.stationId);if(!station.enabled)throw new ConflictException('关联站点已停用');return {...s,name:station.name};});
      if(canonical.startAt>=canonical.endAt||Date.parse(canonical.startAt)<=Date.now()||Date.parse(canonical.startAt)>Date.parse(trip.departureAt)||Date.parse(canonical.endAt)<Date.parse(stops.at(-1)!.arrivalAt)||Date.parse(canonical.endAt)>Date.now()+366*86400000)throw new BadRequestException('占用时段须在未来、覆盖全程且结束不超过 366 天；请明确填写准备和衔接时间');
      const cfgRow=db.prepare('SELECT body FROM dispatch_configs WHERE trip_id=?').get(id);if(!cfgRow)throw new ConflictException('请先登记班次承运模式');const cfg=JSON.parse(String(cfgRow.body)) as Config;version(cfg.version,data.configVersion);
      const vehicle=this.resource(db,'vehicles',canonical.vehicleId),driver=this.resource(db,'drivers',canonical.driverId);version(vehicle.version,data.vehicleVersion);version(driver.version,data.driverVersion);
      const merchant=this.merchant(db,vehicle.merchantId);
      if(!vehicle.enabled||!driver.enabled||vehicle.merchantId!==driver.merchantId)throw new ConflictException('车辆和司机须启用且属于同一承运商');
      if(![...this.auth.demoUsers.values()].some(u=>u.enabled&&u.roles.includes('DRIVER')&&u.driverId===driver.id&&u.permissions.includes('driver.tasks')))throw new ConflictException('司机账号已停用或无任务权限');
      if(cfg.mode==='PREASSIGNED'&&cfg.merchantId!==vehicle.merchantId)throw new ConflictException('车辆和司机不属于售前确定的承运商');
      if(vehicle.seats!<trip.capacity)throw new ConflictException('车辆乘客座位数不足以覆盖班次计划容量');
      if([vehicle,driver].some(r=>r.unavailable.some(b=>overlaps(b.startAt,b.endAt,canonical.startAt,canonical.endAt))))throw new ConflictException('资源在所选时段不可用');
      const operational=db.prepare("SELECT body FROM ops_resources WHERE (kind='VEHICLE' AND json_extract(body,'$.dispatchVehicleId')=?) OR (kind='DRIVER' AND json_extract(body,'$.accountDriverId')=?)").all(vehicle.id,driver.id).map(r=>JSON.parse(String(r.body)));
      if(operational.some(r=>!r.enabled||r.merchantId!==vehicle.merchantId||(r.kind==='VEHICLE'&&r.plate!==vehicle.plate)||(r.blocks||[]).some((b:any)=>overlaps(b.startAt,b.endAt,canonical.startAt,canonical.endAt))))throw new ConflictException('跨业务关联资源已停用、归属不符或时段不可用');
      if(db.prepare("SELECT 1 FROM dispatch_plans WHERE trip_id<>? AND json_extract(body,'$.status')<>'SUSPENDED' AND (vehicle_id=? OR driver_id=?) AND start_at<=? AND end_at>=? LIMIT 1").get(id,vehicle.id,driver.id,canonical.endAt,canonical.startAt))throw new ConflictException('车辆或司机与其他班次安排冲突');
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='commerce_reservations'").get()&&db.prepare("SELECT 1 FROM commerce_reservations WHERE state<>'RELEASED' AND (vehicle_id=? OR vehicle_id IN (SELECT id FROM ops_resources WHERE kind='VEHICLE' AND json_extract(body,'$.dispatchVehicleId')=?) OR driver_id=? OR driver_id IN (SELECT id FROM ops_resources WHERE kind='DRIVER' AND json_extract(body,'$.accountDriverId')=?)) AND ((start_at<=? AND end_at>=?) OR (state='ACTIVE' AND COALESCE((SELECT json_extract(body,'$.endAt') FROM commerce_orders WHERE id=order_id),end_at)<=?)) LIMIT 1").get(vehicle.id,vehicle.id,driver.id,driver.id,canonical.endAt,canonical.startAt,new Date(Date.now()).toISOString()))throw new ConflictException('车辆或司机与租车、包车或运货占用冲突');
      const plan:Plan={tripId:id,version:(before?.version||0)+1,status:'PLANNED',merchantId:vehicle.merchantId,merchantName:merchant.name,mode:cfg.mode,vehicle,driver,startAt:canonical.startAt,endAt:canonical.endAt,reason:canonical.reason,updatedAt:new Date().toISOString(),trip,routeName:route.name,stops};
      db.prepare('INSERT INTO dispatch_plans VALUES(?,?,?,?,?,?,?) ON CONFLICT(trip_id) DO UPDATE SET merchant_id=excluded.merchant_id,vehicle_id=excluded.vehicle_id,driver_id=excluded.driver_id,start_at=excluded.start_at,end_at=excluded.end_at,body=excluded.body').run(id,plan.merchantId,vehicle.id,driver.id,plan.startAt,plan.endAt,JSON.stringify(plan));
      this.audit(db,'plan',id,p,before,plan);db.prepare('INSERT INTO dispatch_requests VALUES(?,?,?,?,?)').run(p.identity.id,requestKey,hash,id,plan.version);return {plan,appliedVersion:plan.version,replayed:false};
    });
  }
  report(p:Principal,id:string,value:unknown) {
    this.allowed(p);if(p.role!=='DRIVER')throw new ForbiddenException('仅任务司机可报告');const data=input(value),requestKey=key(data.requestKey),note=text(data.note,'异常描述',500);
    if(!['DELAY','BREAKDOWN','OTHER'].includes(String(data.kind)))throw new BadRequestException('请选择异常类型');
    const hash=createHash('sha256').update(JSON.stringify({tripId:id,planVersion:data.planVersion,kind:data.kind,note})).digest('hex');
    return this.catalog.transaction(db=>{
      const plan=this.plan(db,id);if(!plan||!this.visible(p,plan))throw new NotFoundException('任务不存在或已改派');
      const previous=db.prepare('SELECT payload_hash,body FROM dispatch_reports WHERE actor_id=? AND request_key=?').get(p.identity.id,requestKey);
      if(previous){if(previous.payload_hash!==hash)throw new ConflictException('请求标识已用于不同报告');return JSON.parse(String(previous.body));}
      version(plan.version,data.planVersion);
      const report={id:randomUUID(),tripId:id,planVersion:plan.version,driverId:plan.driver.id,merchantId:plan.merchantId,kind:data.kind,note,status:'REPORTED',createdAt:new Date().toISOString()};
      db.prepare('INSERT INTO dispatch_reports VALUES(?,?,?,?,?,?,?,?)').run(report.id,id,plan.driver.id,plan.merchantId,p.identity.id,requestKey,hash,JSON.stringify(report));this.audit(db,'report',report.id,p,null,report);return report;
    });
  }
}
