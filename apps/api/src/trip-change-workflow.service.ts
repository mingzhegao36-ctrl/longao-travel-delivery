import {BadRequestException,ConflictException,ForbiddenException,Inject,Injectable,NotFoundException,ServiceUnavailableException} from '@nestjs/common';
import {CatalogService,type Trip,type Route,type Station} from './catalog.service.js';
import {CloudCatalogService} from './cloud-catalog.service.js';
import {demoEnabled} from './auth.service.js';
import {localTripImpact} from './catalog-impact.js';
import {previewAdjustment,type ChangePlan} from './catalog-adjustment.js';
import {openTraveller} from './traveller-crypto.js';
import type { CloudOrder } from './cloud-bus-order-types.js';
import {digest,scope,visible,view,submit,mutate,recipientsFor,type Workflow} from './trip-change-workflow.js';
import type {Principal} from './access.js';
import {readinessView,readinessMutation,type ReadinessContext} from './trip-change-readiness.js';
import {localLinkFacts,type LinkFacts} from './trip-change-links.js';
import {simulationView,recordSimulation} from './trip-change-simulation.js';
import {drillView,drillMutation} from './trip-change-drill.js';
import {executeCapacity,executionView} from './trip-change-execution.js';
import {factHash} from './trip-change-links.js';
import {capacityPreservation} from './trip-capacity-preservation.js';
const decode=(v:unknown):any=>typeof v==='string'?JSON.parse(v):v;
@Injectable()
export class TripChangeWorkflowService {
 constructor(@Inject(CatalogService) private readonly local:CatalogService,@Inject(CloudCatalogService) private readonly cloud:CloudCatalogService){}
 private freshness(plan:ChangePlan,trip:Trip|undefined,routes:Route[],stations:Station[],impact:any){if(!trip)return false;try{return previewAdjustment(trip,routes,stations,impact,{sourceRevision:plan.preview.sourceRevision,proposal:plan.preview.proposal}).previewToken===plan.preview.previewToken;}catch(e){if(e instanceof BadRequestException||e instanceof ConflictException||e instanceof NotFoundException)return false;throw e;}}
 run(p:Principal,action:string,id='',input:unknown={}){
  scope(p);
  if(action.startsWith('DRILL_')&&!demoEnabled())throw new ForbiddenException('执行演练仅在本地演示环境开放，未连接真实执行器');
  if(action.startsWith('EXECUTION_')&&!demoEnabled())throw new ForbiddenException('容量执行仅支持本地存储，云端尚未接通');
  if(!demoEnabled())return this.cloudRun(p,action,id,input);
  return this.local.transaction(db=>{
   const all=db.prepare('SELECT body FROM trip_change_workflows ORDER BY rowid DESC').all().map(r=>decode(r.body) as Workflow);
   const context=(plan:ChangePlan)=>{
    const items=db.prepare('SELECT kind,body FROM catalog_items').all().map(r=>({kind:r.kind,body:decode(r.body)}));
    const trip=items.find(r=>r.kind==='trips'&&r.body.id===plan.tripId)?.body as Trip|undefined,routes=items.filter(r=>r.kind==='routes').map(r=>r.body as Route),stations=items.filter(r=>r.kind==='stations').map(r=>r.body as Station);
    const rows=db.prepare("SELECT owner_id,body FROM bus_orders WHERE json_extract(body,'$.selection.tripId')=? ORDER BY id").all(plan.tripId);
    const orders=rows.map(row=>{const o=decode(row.body),tickets=db.prepare('SELECT t.passenger_id,t.body,c.ticket_id AS checked,r.kind,l.ticket_id AS released FROM bus_tickets t LEFT JOIN bus_checkins c ON c.ticket_id=t.id LEFT JOIN ticket_restrictions r ON r.ticket_id=t.id LEFT JOIN bus_ticket_releases l ON l.ticket_id=t.id WHERE t.order_id=? ORDER BY t.id').all(o.id);
     return {ownerId:String(row.owner_id),order:o,extra:tickets,excluded:tickets.filter(t=>t.checked||t.released||t.kind).map(t=>String(t.passenger_id))};});
    const audience=recipientsFor(plan,orders),route=trip&&routes.find(r=>r.id===trip.routeId);
    const impact=trip&&route?localTripImpact(db,trip,route,stations,String(trip.version)):null;
    const orderIds="SELECT id FROM bus_orders WHERE json_extract(body,'$.selection.tripId')=?";
    const linked:any[]=['bus_refunds','ticket_corrections','bus_ticket_releases'].map(table=>db.prepare(`SELECT * FROM ${table} WHERE order_id IN (${orderIds}) ORDER BY rowid`).all(plan.tripId));
    linked.push(db.prepare('SELECT * FROM dispatch_plans WHERE trip_id=? ORDER BY rowid').all(plan.tripId),db.prepare('SELECT * FROM bus_checkins WHERE trip_id=? ORDER BY rowid').all(plan.tripId));
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='commerce_orders' AND type='table'").get())linked.push(db.prepare("SELECT body FROM commerce_orders WHERE json_extract(body,'$.tripId')=? ORDER BY id").all(plan.tripId));
    return {...audience,trip,routes,stations,impact,capacityPreservation:capacityPreservation(db,plan,trip),links:()=>localLinkFacts(db,plan.tripId),linkedDigest:digest(linked),fresh:!!trip&&!!route&&this.freshness(plan,trip,routes,stations,impact)};
   };
   if(action.startsWith('EXECUTION_')){
    if(scope(p).user)throw new ForbiddenException('执行核对仅限业务人员');
    const w=all.find(w=>w.id===id);if(!w)throw new NotFoundException('调整记录不存在');
    const ec=()=>{const c=context(w.plan);return {...c,links:c.links(),suspended:!!db.prepare('SELECT 1 FROM trip_suspensions WHERE trip_id=?').get(w.tripId)};};
    const c=ec(),updated=action==='EXECUTION_GET'?w:executeCapacity(db,w,p,input,c);
    if(action!=='EXECUTION_GET'){
     // Exact replay does not assert that later legitimate business activity is unchanged.
     if(updated!==w){const after=ec();if(factHash(after.links)!==updated.execution!.preservedLinksHash||factHash(after.trip)!==factHash(updated.execution!.after)||(updated.execution!.preservedInvariantHash?(!after.capacityPreservation?.safe||after.capacityPreservation.invariantToken!==updated.execution!.preservedInvariantHash):(updated.execution!.preservedTicketFactsHash&&after.capacityPreservation?.token!==updated.execution!.preservedTicketFactsHash)))throw new ConflictException('执行后业务核对失败，本次事务回滚');
      db.prepare('UPDATE trip_change_workflows SET body=? WHERE id=?').run(JSON.stringify(updated),id);
     }
    }
    const after=ec();return {workflow:view(updated,p,after.fresh&&after.audienceDigest===updated.audienceDigest),...executionView(updated,p,after)};
   }
   const result=this.operate(p,action,id,input,all,(planId)=>{const row=db.prepare('SELECT body FROM trip_change_plans WHERE id=?').get(planId);if(!row)throw new NotFoundException('草稿不存在');return decode(row.body);},context);
   if(result.changed){const w=result.changed;db.prepare('INSERT INTO trip_change_workflows(id,trip_id,body) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(w.id,w.tripId,JSON.stringify(w));}
   return result.response;
  });
 }
 private operate(p:Principal,action:string,id:string,input:unknown,all:Workflow[],getPlan:(id:string)=>ChangePlan,context:(p:ChangePlan)=>ReadinessContext&{recipients:Workflow['recipients'];links:()=>LinkFacts}):{response:any;changed:Workflow|null}{
  if(action==='LIST')return {response:{role:p.role,canSubmit:scope(p).submit,items:all.filter(w=>visible(w,p)).map(w=>{const c=context(w.plan);return view(w,p,c.fresh&&c.audienceDigest===w.audienceDigest);})},changed:null};
  if(action==='SUBMIT'){const plan=getPlan(id),c=context(plan),w=submit(plan,c.recipients,c.audienceDigest,p,input,all,c.fresh);return {response:view(w,p,c.fresh&&c.audienceDigest===w.audienceDigest),changed:w};}
  const w=all.find(w=>w.id===id);if(!w||!visible(w,p))throw new NotFoundException('调整记录不存在');const c=context(w.plan),fresh=c.fresh&&c.audienceDigest===w.audienceDigest;
  if(action==='GET')return {response:view(w,p,fresh),changed:null};
  if(action.startsWith('DRILL_')){const dc={...c,links:c.links()},updated=action==='DRILL_GET'?w:drillMutation(w,p,action,input,dc);return {response:{workflow:view(updated,p,fresh),...drillView(updated,p,dc)},changed:action==='DRILL_GET'?null:updated};}
  if(action==='SIMULATION_GET'||action==='SIMULATION_RECORD'){
   const sc={...c,links:c.links()},updated=action==='SIMULATION_RECORD'?recordSimulation(w,p,input,sc):w;
   return {response:{workflow:view(updated,p,fresh),...simulationView(updated,p,sc)},changed:action==='SIMULATION_RECORD'?updated:null};
  }
  if(action==='PREFLIGHT_GET')return {response:{workflow:view(w,p,fresh),...readinessView(w,p,c)},changed:null};
  if(['COORDINATE','CHECKPOINT','PREFLIGHT_RECORD'].includes(action)){const updated=readinessMutation(w,p,action,input,c);return {response:{workflow:view(updated,p,fresh),...readinessView(updated,p,c)},changed:updated};}
  const updated=mutate(w,p,action,input,fresh);return {response:view(updated,p,fresh),changed:updated};
 }
  private async cloudRun(p: Principal, action: string, id: string, input: unknown) {
    if (process.env.BUS_ORDER_STORE !== 'mysql') {
      throw new ServiceUnavailableException('乘客选择需要订单存储接入，未知影响不能作为空名单');
    }
    const readOnly = ['LIST', 'GET', 'PREFLIGHT_GET', 'SIMULATION_GET'].includes(action);
    const snapshot = readOnly ? this.cloud.readSnapshot.bind(this.cloud) : this.cloud.snapshot.bind(this.cloud);
    return snapshot(async (tx, appid, items) => {
      const all = (await tx.query<{body: unknown}>(
        'SELECT body FROM cloud_trip_change_workflows WHERE appid=$1', [appid],
      )).rows.map(r => decode(r.body) as Workflow).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const plans = (await tx.query<{body: unknown}>(
        'SELECT body FROM cloud_trip_change_plans WHERE appid=$1', [appid],
      )).rows.map(r => decode(r.body) as ChangePlan);
      const needed = action === 'SUBMIT'
        ? [plans.find(x => x.id === id)].filter((x): x is ChangePlan => !!x)
        : all.filter(w => (action === 'LIST' || w.id === id) && visible(w, p)).map(w => w.plan);
      const contexts = new Map<string, ReadinessContext & {recipients: Workflow['recipients']; links: () => LinkFacts}>();
      for (const plan of needed) {
        const trip = items.find(r => r.kind === 'trips' && r.body.id === plan.tripId)?.body as Trip | undefined;
        const routes = items.filter(r => r.kind === 'routes').map(r => r.body as Route);
        const stations = items.filter(r => r.kind === 'stations').map(r => r.body as Station);
        const records = (await tx.query<{id: string; owner_id: string; state: string; body: string}>(
          'SELECT id,owner_id,state,body FROM cloud_bus_orders WHERE appid=$1 AND trip_id=$2 ORDER BY id',
          [appid, plan.tripId],
        )).rows;
        const orders = records.map(row => {
          const order = decode(openTraveller(row.body,
            JSON.stringify(['bus-order-v1', appid, row.owner_id, row.id, row.state]))) as CloudOrder;
          if (order.id !== row.id || order.ownerId !== row.owner_id || order.status !== row.state) {
            throw new ServiceUnavailableException('订单快照不一致');
          }
          return {ownerId: row.owner_id, order, extra: null, excluded: []};
        });
        const audience = recipientsFor(plan, orders);
        const impact = trip ? await this.cloud.impactIn(tx, appid, items, plan.tripId, String(trip.version)) : null;
        const fresh = !!trip && this.freshness(plan, trip, routes, stations, impact);
        const reservations = ['SIMULATION_GET', 'SIMULATION_RECORD'].includes(action)
          ? (await tx.query<{order_id: string; trip_id: string; from_id: string; to_id: string; seats: number; state: string}>(
            'SELECT order_id,trip_id,from_id,to_id,seats,state FROM cloud_bus_reservations WHERE appid=$1'
              + ' AND (trip_id=$2 OR order_id IN (SELECT id FROM cloud_bus_orders WHERE appid=$1 AND trip_id=$2))'
              + ' ORDER BY order_id,from_id,to_id', [appid, plan.tripId],
          )).rows : [];
        const links = (): LinkFacts => ({
          mode: 'mysql-orders-only', orders: orders.map(r => ({id: r.order.id, body: r.order})),
          reservations, tickets: null, checkins: null, releases: null, refunds: null, corrections: null,
          restrictions: null, dispatch: null, freight: null,
        });
        contexts.set(plan.id, {...audience, trip, routes, stations, impact, fresh, links});
      }
      const result = this.operate(p, action, id, input, all, planId => {
        const plan = plans.find(x => x.id === planId);
        if (!plan) throw new NotFoundException('草稿不存在');
        return plan;
      }, plan => contexts.get(plan.id)!);
      if (result.changed) {
        const w = result.changed;
        await tx.query('INSERT INTO cloud_trip_change_workflows(appid,id,trip_id,body) VALUES($1,$2,$3,$4)'
          + ' ON DUPLICATE KEY UPDATE body=VALUES(body)', [appid, w.id, w.tripId, JSON.stringify(w)]);
      }
      return result.response;
    });
  }
}
