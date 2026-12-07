import {BadRequestException, ConflictException} from '@nestjs/common';
import type {DatabaseSync} from 'node:sqlite';
import type {Trip, Route, Station} from './catalog.service.js';
import {segmentInventory} from './bus-inventory.js';

export interface ImpactCheck {key:string;label:string;count:number|null;detail:string}
type Segment={fromId:string;toId:string;capacity:number;occupied:number;remaining:number};
export function checkImpactVersion(version:unknown, trip:Trip) {
 if(typeof version!=='string'||!/^[1-9]\d{0,9}$/.test(version))throw new BadRequestException('请提供当前班次版本');
 if(Number(version)!==trip.version)throw new ConflictException('班次已更新，请刷新列表后重新检查');
}
export function impactSnapshot(trip:Trip,route:Route,stations:Station[],segments:Segment[]|null,checks:ImpactCheck[],dataMode:string) {
 return {
  trip:{id:trip.id,version:trip.version,routeName:route.name,departureAt:trip.departureAt,capacity:trip.capacity,enabled:trip.enabled},
  capturedAt:new Date().toISOString(),dataMode,
  segments:segments?.map(s=>({...s,fromName:stations.find(x=>x.id===s.fromId)?.name||'站点待核对',toName:stations.find(x=>x.id===s.toId)?.name||'站点待核对'}))??null,
  occupancyFloor:segments?Math.max(0,...segments.map(s=>s.occupied)):null,
  checks,
  notice:'仅检查当前关联记录，不执行班次变更。占用下限不是可保存容量；车辆、调度及其他约束仍须核对，保存时服务端重新校验。未接入的项目不能按零影响处理。',
 };
}
// Aggregates only: never return passenger/contact data, ticket codes or raw order bodies.
export function localTripImpact(db:DatabaseSync,trip:Trip,route:Route,stations:Station[],version:unknown) {
 checkImpactVersion(version,trip);
 const count=(sql:string)=>Number(db.prepare(sql).get(trip.id)!.n);
 const orders="SELECT id FROM bus_orders WHERE json_extract(body,'$.selection.tripId')=?";
 const checks:ImpactCheck[]=[
  {key:'orders',label:'历史客运订单',count:count(`SELECT COUNT(*) n FROM bus_orders WHERE id IN (${orders})`),detail:'包含取消和到期订单，原单快照保留'},
  {key:'occupiedOrders',label:'仍占座的客运订单',count:count("SELECT COUNT(DISTINCT order_id) n FROM bus_reservations r WHERE trip_id=? AND state IN ('HELD','SOLD') AND seats>(SELECT COUNT(*) FROM bus_ticket_releases rel WHERE rel.order_id=r.order_id)"),detail:'按订单去重；过期但尚未释放的预留仍计入'},
  {key:'tickets',label:'已生成票券',count:count(`SELECT COUNT(*) n FROM bus_tickets WHERE order_id IN (${orders})`),detail:'历史票券总数，不等于当前可用票'},
  {key:'checkins',label:'核销记录',count:count('SELECT COUNT(*) n FROM bus_checkins WHERE trip_id=?'),detail:'历史核销记录不因变更被删除'},
  {key:'releases',label:'退款放座记录',count:count(`SELECT COUNT(*) n FROM bus_ticket_releases WHERE order_id IN (${orders})`),detail:'已按票释放记录，不重复计入有效占座'},
  {key:'refunds',label:'退票申请记录',count:count(`SELECT COUNT(*) n FROM bus_refunds WHERE order_id IN (${orders})`),detail:'包含已结束申请，处理前须核对原状态'},
  {key:'corrections',label:'票券纠错记录',count:count(`SELECT COUNT(*) n FROM ticket_corrections WHERE order_id IN (${orders})`),detail:'包含已结束纠错，原截止及资金状态须保留'},
  {key:'dispatch',label:'调度安排',count:count('SELECT COUNT(*) n FROM dispatch_plans WHERE trip_id=?'),detail:'包含历史安排，车辆/司机需另行协调'},
 ];
 const hasCommerce=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='commerce_orders'").get();
 checks.push({key:'freight',label:'未结束跟班货运订单',count:hasCommerce?count("SELECT COUNT(*) n FROM commerce_orders WHERE json_extract(body,'$.tripId')=? AND json_extract(body,'$.kind')='FREIGHT' AND json_extract(body,'$.status') IN ('REQUESTED','QUOTED','AWAITING_PAYMENT','BOOKED','IN_SERVICE')"):null,detail:hasCommerce?'只统计关联本班次、尚未结束的运货订单；不是货舱容量核验':'货运存储尚未初始化，影响未知'});
 return impactSnapshot(trip,route,stations,segmentInventory(db,trip.id,route.stationIds,trip.capacity),checks,'local-persisted-demo');
}
