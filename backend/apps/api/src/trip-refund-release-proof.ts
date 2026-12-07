import type {DatabaseSync} from 'node:sqlite';
import {factHash,type LinkFacts} from './trip-change-links.js';
import {refundCost} from './refund-policy.js';
import {ticketMoneyProof} from './trip-ticket-money-proof.js';

// Read-only proof for original and corrected ticket refunds. Never repairs records.
export function refundReleaseProof(db:DatabaseSync,facts:LinkFacts,claims:any[],payments:any[]){
 const blockers:{key:string;label:string}[]=[],add=(key:string,label:string)=>blockers.push({key:'refund-proof:'+key,label});
 const tickets=new Map((facts.tickets||[]).map(t=>[t.id,t])),orders=new Map(facts.orders.map(o=>[o.id,o.body]));
 const refunds=facts.refunds||[],success=refunds.filter(r=>r.body?.state==='SUCCEEDED'),expected=new Map<string,{refundId:string;orderId:string;at:string}>();
 const receiptRows:any[]=[],gatewayRows:any[]=[];
 const corrected=ticketMoneyProof(db,facts,payments);blockers.push(...corrected.blockers);
 const known=new Set<string>(),expectedParts=[...corrected.expectedRefunds];
 for(const paid of payments){receiptRows.push(...db.prepare('SELECT * FROM refund_receipts WHERE payment_id=? ORDER BY refund_id').all(paid.payment_id));gatewayRows.push(...db.prepare('SELECT * FROM local_refund_gateway WHERE payment_id=? ORDER BY id').all(paid.payment_id));}
 const parse=(value:unknown)=>{try{return JSON.parse(String(value));}catch{return null;}};
 function verify(intent:any,orderId:string){
  const paid=payments.find(p=>p.payment_id===intent?.paymentId&&p.order_id===orderId),receipts=receiptRows.filter(x=>x.refund_id===intent?.id),gateways=gatewayRows.filter(x=>x.id===intent?.id),receipt=receipts[0],gateway=gateways[0],result=parse(receipt?.body),authoritative=parse(gateway?.body);
  if(!intent||known.has(intent.id)||!paid||intent.orderId!==orderId||intent.paymentTransactionId!==paid.transaction_id||intent.currency!=='CNY'||intent.mode!=='LOCAL_SIMULATION'||paid.currency!=='CNY'||paid.mode!=='LOCAL_SIMULATION'||!Number.isSafeInteger(intent.amountFen)||intent.amountFen<0||receipts.length!==1||gateways.length!==1||!result||!authoritative||factHash(result)!==factHash(authoritative)||result.state!=='SUCCEEDED'||!result.transactionId||!Number.isFinite(Date.parse(result.succeededAt))||['id','orderId','paymentId','paymentTransactionId','amountFen','currency','mode'].some(k=>result?.[k]!==intent?.[k])||receipt?.payment_id!==intent?.paymentId||receipt?.transaction_id!==result?.transactionId||receipt?.amount_fen!==intent?.amountFen||gateway?.payment_id!==intent?.paymentId||gateway?.amount_fen!==intent?.amountFen)add(String(intent?.id),'退款拆分交易、金额或成功凭证不一致');
  if(intent?.id)known.add(intent.id);return result;
 }
 for(const p of corrected.expectedRefunds)verify(p.intent,tickets.get(p.ticketId)?.order_id);
 for(const r of success){
  const b=r.body,o=orders.get(r.order_id),intent=b.intent,lines=Array.isArray(b.lines)?b.lines:[],paid=payments.find(p=>p.payment_id===o?.paymentId&&p.order_id===r.order_id);
  let valid=!!o&&!!paid&&b.id===r.id&&b.orderId===r.order_id&&b.mode==='LOCAL_SIMULATION'&&lines.length>0&&new Set(lines.map((l:any)=>l?.ticketId)).size===lines.length;
  let amount=0,fee=0;
  for(const l of lines){const ticket=tickets.get(l?.ticketId);let cost;try{cost=refundCost(l.paidFen,l.rate);}catch{cost=null;}
   if(!ticket||ticket.order_id!==r.order_id||ticket.passenger_id!==l.passengerId||l.paidFen!==ticket.body.unitFareFen||!cost||cost.refundFen!==l.refundFen||cost.feeFen!==l.feeFen||!Number.isFinite(Date.parse(l.appliedAt)))valid=false;
   amount+=l?.refundFen;fee+=l?.feeFen;
  }
  if(!Number.isSafeInteger(amount)||!Number.isSafeInteger(fee)||amount!==b.amountFen||fee!==b.feeFen||!intent||intent.id!==r.id||intent.orderId!==r.order_id||intent.paymentId!==o?.paymentId||intent.paymentTransactionId!==paid?.transaction_id||intent.amountFen!==amount||intent.currency!=='CNY'||intent.mode!=='LOCAL_SIMULATION'||paid?.currency!=='CNY'||paid?.mode!=='LOCAL_SIMULATION')valid=false;
  const parts=b.intents===undefined?[intent]:b.intents;
  if(!Array.isArray(parts)||!parts.length||parts.reduce((s:number,p:any)=>s+p?.amountFen,0)!==amount)valid=false;
  const results=(Array.isArray(parts)?parts:[]).map((p:any)=>verify(p,r.order_id));
  if(b.intents!==undefined&&!(amount===0&&parts.length===1&&factHash(parts[0])===factHash(intent))){
   const rows=corrected.proof.money.filter(m=>m.parent_id===r.id);
   for(const l of lines)if(rows.filter(m=>m.ticket_id===l.ticketId).reduce((s,m)=>s+Number(m.amount_fen),0)!==l.refundFen)valid=false;
   for(const p of Array.isArray(parts)?parts:[]){const row=rows.find(m=>m.id===p.id);if(!row||!lines.some((l:any)=>l.ticketId===row.ticket_id))valid=false;else expectedParts.push({intent:p,ticketId:String(row.ticket_id),parentId:r.id,kind:'BUS'});}
  }
  if(!valid)add(r.id,'成功退款的原交易、金额或网关/回执依据不一致，不能用于容量调整');
  const latest=Math.max(...results.map(x=>Date.parse(x?.succeededAt)));
  for(const l of lines){if(!l?.ticketId)continue;if(expected.has(l.ticketId))add('duplicate:'+l.ticketId,'同一票券存在重复成功退款依据');const release=(facts.releases||[]).find(x=>x.ticket_id===l.ticketId),at=b.intents===undefined?results[0]?.succeededAt:release?.created_at;
   if(!Number.isFinite(Date.parse(at))||Date.parse(at)<latest||Date.parse(at)>Date.parse(b.updatedAt))add('release-time:'+l.ticketId,'放座时间与全部退款成功时间不一致');expected.set(l.ticketId,{refundId:r.id,orderId:r.order_id,at});}
 }
 for(const p of expectedParts){const rows=corrected.proof.money.filter(m=>m.id===p.intent.id),m=rows[0];if(rows.length!==1||m.parent_id!==p.parentId||m.ticket_id!==p.ticketId||m.kind!==p.kind||m.payment_id!==p.intent.paymentId||m.amount_fen!==p.intent.amountFen||factHash(parse(m.body))!==factHash(p.intent)||!corrected.proof.funds.some(f=>f.ticket_id===p.ticketId&&f.payment_id===p.intent.paymentId))add(p.intent.id+':allocation','逐票原路退款分配与成功交易不一致');}
 for(const m of corrected.proof.money)if(!expectedParts.some(p=>p.intent.id===m.id))add(String(m.id)+':orphan','存在未完成或未匹配的逐票退款分配');
 for(const f of corrected.proof.funds){const allocated=corrected.proof.money.filter(m=>m.ticket_id===f.ticket_id&&m.payment_id===f.payment_id).reduce((s,m)=>s+Number(m.amount_fen),0);if(!Number.isSafeInteger(allocated)||allocated>Number(f.amount_fen))add(String(f.ticket_id)+':over-refund','单票资金来源退款超过原分配');}
 for(const [id,e]of expected){const release=(facts.releases||[]).filter(r=>r.ticket_id===id),claim=claims.filter(c=>c.ticket_id===id),held=(facts.restrictions||[]).filter(r=>r.ticket_id===id);
  if(release.length!==1||release[0].order_id!==e.orderId||release[0].refund_id!==e.refundId||release[0].created_at!==e.at||claim.length!==1||claim[0].refund_id!==e.refundId||held.length!==1||held[0].kind!=='REFUNDED')add('release:'+id,'成功退款与逐票放座、退款占用或作废标记不一致');
 }
 for(const r of facts.releases||[])if(!expected.has(r.ticket_id))add('orphan-release:'+r.ticket_id,'放座记录缺少已核对的成功退款依据');
 for(const c of claims)if(!expected.has(c.ticket_id))add('claim:'+c.ticket_id,'存在未完成或未匹配的退款票券占用');
 for(const r of facts.restrictions||[])if(r.kind!=='REFUNDED'||!expected.has(r.ticket_id))add('restriction:'+r.ticket_id,'票券限制不属于已核对的成功退款');
 for(const paid of payments){const rows=receiptRows.filter(r=>r.payment_id===paid.payment_id),sum=rows.reduce((n,r)=>n+Number(r.amount_fen),0);
  if(rows.some(r=>!Number.isSafeInteger(r.amount_fen)||r.amount_fen<0||!known.has(r.refund_id))||!Number.isSafeInteger(sum)||sum>paid.amount_fen)add('total:'+paid.payment_id,'退款回执合计或原收款归属异常');
 }
 for(const g of gatewayRows)if(!known.has(g.id))add('gateway:'+g.id,'原交易存在未匹配或未完成的退款网关记录');
 return {blockers,completedCorrections:corrected.completedCorrections,successfulRefunds:success.length,releasedTickets:expected.size,proof:{receiptRows,gatewayRows,corrected:corrected.proof}};
}
