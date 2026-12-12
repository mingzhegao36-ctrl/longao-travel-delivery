import type {DatabaseSync} from 'node:sqlite';
import type {LinkFacts} from './trip-change-links.js';
import {factHash} from './trip-change-links.js';
import {passengerFare} from './bus-pricing.js';

// Reconstruct completed corrections from the immutable order price and payment sources.
// This is a read-only execution gate, never a repair or a payment operation.
export function ticketMoneyProof(db:DatabaseSync,facts:LinkFacts,payments:any[]) {
 const blockers:{key:string;label:string}[]=[],add=(id:string)=>blockers.push({key:'ticket-money:'+id,label:'纠错、逐票资金来源或净实付依据不一致，须核对原售后'});
 const tickets=facts.tickets||[],orders=new Map(facts.orders.map(o=>[o.id,o.body])),corrections=facts.corrections||[];
 const funds:any[]=[],money:any[]=[],gateways:any[]=[],expectedRefunds:{intent:any;ticketId:string;parentId:string;kind:string}[]=[];
 const expectedPayments=new Set(facts.orders.map(o=>o.body.paymentId).filter(Boolean));
 for(const t of tickets){
  const o=orders.get(t.order_id),line=o?.pricing?.tickets?.find((l:any)=>l.passengerId===t.passenger_id);
  const chain=corrections.filter(c=>c.ticket_id===t.id).sort((a,b)=>a.body.ticketVersion-b.body.ticketVersion);
  const fs=db.prepare('SELECT * FROM ticket_funding WHERE ticket_id=? ORDER BY payment_id').all(t.id);funds.push(...fs);
  const ms=db.prepare('SELECT * FROM ticket_money_refunds WHERE ticket_id=? ORDER BY id').all(t.id);money.push(...ms);
  if(!line){add(t.id);continue;}
  let previous=o.passengers.find((p:any)=>p.id===t.passenger_id),fare=line.unitFareFen,kind=line.ticketType,eligible=line.eligibleCompanion;
  const sources=new Map<string,number>([[o.paymentId,line.unitFareFen]]);
  for(const [i,c]of chain.entries()){
   const b=c.body,m=b.money;let next;
   try{next=passengerFare(b.proposed.birthDate,o.pricing.rideDate,o.pricing.adultFareFen,o.pricing.ruleVersion);next.unitFareFen=Math.max(0,next.unitFareFen-(line.discountFen||0));}catch{add(c.id);continue;}
   const difference=next.unitFareFen-fare;
   if(b.id!==c.id||b.orderId!==t.order_id||c.order_id!==t.order_id||b.ticketId!==t.id||b.state!=='APPLIED'||b.ticketVersion!==i||!b.samePerson||!b.reviewedBy||!b.evidenceSummary||factHash(b.before)!==factHash(previous)||b.proposed.id!==t.passenger_id||b.differenceFen!==difference||b.newFareFen!==next.unitFareFen||!Number.isFinite(Date.parse(b.appliedAt)))add(c.id);
   if(difference>0){
    const intent=m?.payment,paid=payments.find(p=>p.payment_id===intent?.id),row=db.prepare('SELECT * FROM local_payment_gateway WHERE id=?').get(intent?.id||'');if(row)gateways.push(row);
    let result:any;try{result=JSON.parse(String(row?.body));}catch{}
    if(m?.kind!=='PAYMENT'||m.state!=='PAID'||m.amountFen!==difference||intent?.amountFen!==difference||intent?.orderId!==t.order_id||intent?.currency!=='CNY'||!paid||paid.order_id!==t.order_id||paid.amount_fen!==difference||paid.currency!=='CNY'||paid.mode!=='LOCAL_SIMULATION'||result?.state!=='PAID'||result?.transactionId!==paid.transaction_id||result?.paidAt!==paid.paid_at||m.paidAt!==paid.paid_at||['id','orderId','amountFen','currency','appId','merchantId','deadline'].some(k=>result?.[k]!==intent?.[k])||Date.parse(paid.paid_at)<Date.parse(m.approvedAt)||!(Date.parse(paid.paid_at)<Date.parse(b.deadline))||sources.has(intent?.id))add(c.id+':payment');
    if(intent?.id){sources.set(intent.id,difference);expectedPayments.add(intent.id);}
   }else if(difference<0){
    const parts=m?.refunds;
    if(m?.kind!=='REFUND'||m.state!=='SUCCEEDED'||m.amountFen!==-difference||!Array.isArray(parts)||!parts.length||parts.reduce((s:number,p:any)=>s+p.amountFen,0)!==-difference)add(c.id+':refund');
    for(const intent of Array.isArray(parts)?parts:[])expectedRefunds.push({intent,ticketId:t.id,parentId:c.id,kind:'CORRECTION'});
   }else if(m)add(c.id+':unexpected-money');
   previous=b.proposed;fare=next.unitFareFen;kind=next.ticketType;eligible=next.eligibleCompanion;
  }
  if((t.body.correctionVersion||0)!==chain.length||t.body.unitFareFen!==fare||t.body.ticketType!==kind||t.body.name!==previous?.name||(chain.length&&t.body.eligibleCompanion!==eligible))add(t.id+':identity');
  if(fs.length||chain.some(c=>c.body.money)){
   if(fs.length!==sources.size||fs.some(f=>sources.get(String(f.payment_id))!==f.amount_fen))add(t.id+':funding');
   const returned=expectedRefunds.filter(r=>r.ticketId===t.id).reduce((s,r)=>s+r.intent.amountFen,0);
   if([...sources.values()].reduce((s,v)=>s+v,0)-returned!==fare)add(t.id+':net');
  }
 }
 for(const c of corrections)if(!tickets.some(t=>t.id===c.ticket_id&&t.order_id===c.order_id))add(c.id+':orphan');
 for(const p of payments)if(!expectedPayments.has(p.payment_id))add(String(p.payment_id)+':orphan');
 // Include reverse links too: an allocation must not disappear merely because its
 // ticket id was corrupted while the original payment still belongs to this trip.
 for(const p of payments){
  for(const f of db.prepare('SELECT * FROM ticket_funding WHERE payment_id=?').all(p.payment_id))if(!tickets.some(t=>t.id===f.ticket_id)){funds.push(f);add(String(f.ticket_id)+':orphan-funding');}
  for(const m of db.prepare('SELECT * FROM ticket_money_refunds WHERE payment_id=?').all(p.payment_id))if(!money.some(x=>x.id===m.id)){money.push(m);add(String(m.id)+':orphan-allocation');}
 }
 return {blockers,completedCorrections:corrections.length,expectedRefunds,proof:{funds,money,gateways}};
}
