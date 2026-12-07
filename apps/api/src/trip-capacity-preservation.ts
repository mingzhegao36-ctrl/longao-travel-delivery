import {resourcePreservation} from './trip-resource-preservation.js';
import {tripExecutionScope} from './trip-execution-scope.js';
import type {DatabaseSync} from 'node:sqlite';
import type {Trip} from './catalog.service.js';
import type {ChangePlan} from './catalog-adjustment.js';
import {refundReleaseProof} from './trip-refund-release-proof.js';
import {canDisplayTickets,eligibleCompanion} from './bus-tickets.js';
import {factHash,localLinkFacts} from './trip-change-links.js';

export interface CapacityPreservation {safe:boolean;token:string;invariantToken:string;tickets:number;closedRefunds:number;successfulRefunds:number;releasedTickets:number;blockers:{key:string;label:string}[]}
// Local capacity changes and same-day delays retain issued tickets with verified history.
export function capacityPreservation(db:DatabaseSync,plan:ChangePlan,trip:Trip|undefined):CapacityPreservation|undefined {
 const scope=tripExecutionScope(plan,trip);if(!trip||!scope)return;
 const facts=localLinkFacts(db,trip.id),blockers:CapacityPreservation['blockers']=[],add=(key:string,label:string)=>blockers.push({key,label});
 const orderSql="SELECT id FROM bus_orders WHERE json_extract(body,'$.selection.tripId')=?";
 const ticketSql=`SELECT id FROM bus_tickets WHERE order_id IN (${orderSql}) OR json_extract(body,'$.tripId')=?`;
 const read=(sql:string,...args:string[])=>db.prepare(sql).all(...args);
 const claims=read(`SELECT * FROM refund_ticket_claims WHERE ticket_id IN (${ticketSql}) OR refund_id IN (SELECT id FROM bus_refunds WHERE order_id IN (${orderSql})) ORDER BY ticket_id`,trip.id,trip.id,trip.id);
 const payments=read(`SELECT * FROM payment_receipts WHERE order_id IN (${orderSql}) ORDER BY payment_id`,trip.id);
 const codes=read(`SELECT id,token FROM bus_tickets WHERE id IN (${ticketSql}) ORDER BY id`,trip.id,trip.id);
 const money=read(`SELECT * FROM ticket_money_refunds WHERE ticket_id IN (${ticketSql}) OR parent_id IN (SELECT id FROM bus_refunds WHERE order_id IN (${orderSql})) ORDER BY id`,trip.id,trip.id,trip.id);
 for(const key of ['freight'] as const)if(facts[key]===null||facts[key]!.length)add(key,'存在未支持或未知的核销、放座、纠错、限制或客货关联');
 const tickets=facts.tickets||[],orders=new Map(facts.orders.map(o=>[o.id,o.body]));
 for(const {id,body:o}of facts.orders){const ts=tickets.filter(t=>t.order_id===id);
  if(!ts.length&&o.inventoryStatus!=='SOLD')continue;
  let paid=false;try{paid=canDisplayTickets(db,o);}catch{paid=false;}
  const lines=o.pricing?.tickets;
  if(!paid||!Array.isArray(lines)||lines.some((l:any)=>!l||!Number.isSafeInteger(l.unitFareFen)||l.unitFareFen<0)||!Array.isArray(o.passengers)||ts.length!==o.passengers.length||lines.length!==ts.length||new Set(ts.map(t=>t.passenger_id)).size!==ts.length||lines.reduce((n:number,l:any)=>n+l.unitFareFen,0)!==o.amountDueFen)add('paid:'+id,'已出票订单的收款、计价或占座依据不一致');
 }
 for(const [id,o]of orders){
  const active=tickets.filter(t=>t.order_id===id&&!(facts.releases||[]).some(r=>r.ticket_id===t.id));
  const counts=new Map<string,number>();
  for(const child of active.filter(t=>t.body.ticketType==='CHILD_HALF')){
   const adult=active.find(t=>t.passenger_id===child.body.companionId&&eligibleCompanion(o,t.body));
   const count=(counts.get(child.body.companionId)||0)+1;counts.set(child.body.companionId,count);
   if(!adult||count>2)add('companion:'+child.id,'有效儿童票的陪同关联缺失或超过一成人两儿童限制');
  }
 }
 for(const t of tickets){const o=orders.get(t.order_id),b=t.body,line=o?.pricing?.tickets?.find((l:any)=>l?.passengerId===t.passenger_id);
  if(!o||!line||b.id!==t.id||b.orderId!==t.order_id||b.passengerId!==t.passenger_id||b.tripId!==trip.id||b.fromId!==o.selection?.from?.id||b.toId!==o.selection?.to?.id||!o.passengers?.some((x:any)=>x.id===t.passenger_id)||!Number.isSafeInteger(b.unitFareFen)||b.unitFareFen<0||(!(b.correctionVersion)&& (b.unitFareFen!==line.unitFareFen||b.ticketType!==line.ticketType))||!codes.find(x=>x.id===t.id&&typeof x.token==='string'&&x.token.length===64))add('ticket:'+t.id,'票券与原订单、计价或票码依据不一致');
 }
 const refundTransactions:unknown[]=[];let closedRefunds=0;
 for(const r of facts.refunds||[]){const b=r.body,lines=[...(Array.isArray(b?.lines)?b.lines:[]),...(Array.isArray(b?.withdrawnLines)?b.withdrawnLines:[])];
  if(!['WITHDRAWN','REJECTED','SUCCEEDED'].includes(b?.state)||b.id!==r.id||b.orderId!==r.order_id||!orders.has(r.order_id)||!lines.length||new Set(lines.map((l:any)=>l.ticketId)).size!==lines.length||lines.some((l:any)=>!tickets.some(t=>t.id===l.ticketId&&t.order_id===r.order_id&&t.passenger_id===l.passengerId)))add('refund:'+r.id,'退票申请未结束或历史票券关联不一致');else if(b.state!=='SUCCEEDED')closedRefunds++;
  const ids=new Set([r.id,b?.intent?.id,...(Array.isArray(b?.intents)?b.intents.map((x:any)=>x.id):[])].filter((x):x is string=>typeof x==='string'));
  for(const id of ids){const rows=[...read('SELECT * FROM local_refund_gateway WHERE id=?',id),...read('SELECT * FROM refund_receipts WHERE refund_id=?',id)];refundTransactions.push(...rows);if(rows.length&&b?.state!=='SUCCEEDED')add('refund-transaction:'+id,'已结束申请仍有关联退款交易，不能按未退款历史放行');}
 }
 const released=refundReleaseProof(db,facts,claims,payments);blockers.push(...released.blockers);
 const resources=resourcePreservation(db,facts,trip,plan.preview.proposal.capacity,scope==='SAME_DAY_DELAY');blockers.push(...resources.blockers);
 const evidence={schema:3,facts,claims,payments,codes,money,refundTransactions,releaseProof:released.proof,resourceProof:resources.proof};
 const token=factHash(evidence),normalized=structuredClone(evidence);for(const row of normalized.facts.orders)for(const k of ['departureAt','originDepartureAt','cutoffAt'])delete row.body.selection[k];
 const invariantToken=factHash(normalized);
 return {safe:blockers.length===0,token,invariantToken,tickets:tickets.length,closedRefunds,successfulRefunds:released.successfulRefunds,releasedTickets:released.releasedTickets,blockers};
}
