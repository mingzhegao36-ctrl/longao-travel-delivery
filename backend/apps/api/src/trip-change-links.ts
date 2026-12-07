import type {DatabaseSync} from 'node:sqlite';
import {digest} from './trip-change-workflow.js';
export const canonical=(v:any):any=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
export const factHash=(v:unknown)=>digest(canonical(v));
// Internal facts only. Raw bodies never leave the calculation boundary.
export interface LinkFacts {mode:string;orders:any[];reservations:any[];tickets:any[]|null;checkins:any[]|null;releases:any[]|null;refunds:any[]|null;corrections:any[]|null;restrictions:any[]|null;dispatch:any[]|null;freight:any[]|null;resources?:{items:any[];plans:any[];commerce:any[]|null}}
export function localLinkFacts(db:DatabaseSync,tripId:string):LinkFacts {
 const read=(sql:string,...args:string[])=>db.prepare(sql).all(...args).map((r:any)=>({...r,...(r.body?{body:JSON.parse(String(r.body))}:{})}));
 const orders="SELECT id FROM bus_orders WHERE json_extract(body,'$.selection.tripId')=?";
 const tickets=`SELECT id FROM bus_tickets WHERE order_id IN (${orders}) OR json_extract(body,'$.tripId')=?`;
 return {mode:'local-persisted-demo',orders:read(`SELECT id,body FROM bus_orders WHERE id IN (${orders}) ORDER BY id`,tripId),
  reservations:read(`SELECT * FROM bus_reservations WHERE trip_id=? OR order_id IN (${orders}) ORDER BY order_id,from_id,to_id`,tripId,tripId),
  tickets:read(`SELECT id,order_id,passenger_id,body FROM bus_tickets WHERE id IN (${tickets}) ORDER BY id`,tripId,tripId),
  checkins:read(`SELECT * FROM bus_checkins WHERE trip_id=? OR ticket_id IN (${tickets}) ORDER BY ticket_id`,tripId,tripId,tripId),
  releases:read(`SELECT * FROM bus_ticket_releases WHERE order_id IN (${orders}) OR ticket_id IN (${tickets}) ORDER BY ticket_id`,tripId,tripId,tripId),
  refunds:read(`SELECT id,order_id,body FROM bus_refunds WHERE order_id IN (${orders}) ORDER BY id`,tripId),
  corrections:read(`SELECT id,order_id,ticket_id,body FROM ticket_corrections WHERE order_id IN (${orders}) OR ticket_id IN (${tickets}) ORDER BY id`,tripId,tripId,tripId),
  restrictions:read(`SELECT ticket_id,kind FROM ticket_restrictions WHERE ticket_id IN (${tickets}) ORDER BY ticket_id`,tripId,tripId),
  dispatch:read('SELECT trip_id,body FROM dispatch_plans WHERE trip_id=?',tripId),
  resources:{items:read('SELECT kind,id,body FROM dispatch_resources ORDER BY kind,id'),plans:read('SELECT trip_id,vehicle_id,driver_id,start_at,end_at FROM dispatch_plans WHERE trip_id<>? ORDER BY trip_id',tripId),commerce:db.prepare("SELECT 1 FROM sqlite_master WHERE name='commerce_reservations' AND type='table'").get()?read('SELECT order_id,vehicle_id,driver_id,start_at,end_at,state FROM commerce_reservations ORDER BY order_id'):null},
  freight:db.prepare("SELECT 1 FROM sqlite_master WHERE name='commerce_orders' AND type='table'").get()?read("SELECT id,body FROM commerce_orders WHERE json_extract(body,'$.tripId')=? AND json_extract(body,'$.kind')='FREIGHT' ORDER BY id",tripId):null};
}
