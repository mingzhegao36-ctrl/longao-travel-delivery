import {ConflictException} from '@nestjs/common';
import type {DatabaseSync} from 'node:sqlite';
import type {BusOrder} from './bus-orders.service.js';
import type {BusTicket} from './bus-tickets.js';
import type {RefundIntent,RefundResult} from './refund-gateway.js';

export function seedTicketFunding(db:DatabaseSync,order:BusOrder,ticket:BusTicket) {
 if(!db.isTransaction)throw new Error('逐票资金须在事务内处理');
 const paid=db.prepare('SELECT * FROM payment_receipts WHERE payment_id=? AND order_id=?').get(order.paymentId||'',order.id);
 const line=order.pricing?.tickets.find(l=>l.passengerId===ticket.passengerId);
 if(!paid||!line)throw new ConflictException('原票收款快照不完整');
 db.prepare('INSERT OR IGNORE INTO ticket_funding VALUES(?,?,?)').run(ticket.id,order.paymentId!,line.unitFareFen);
}

export function pendingTicketMoney(db:DatabaseSync,ticketId:string) {
 return !!db.prepare('SELECT 1 FROM ticket_money_refunds a WHERE ticket_id=? AND NOT EXISTS (SELECT 1 FROM refund_receipts r WHERE r.refund_id=a.id)').get(ticketId);
}
export function newestPaymentSources(db:DatabaseSync,ticketId:string) {
 return db.prepare('SELECT f.payment_id FROM ticket_funding f JOIN payment_receipts p ON p.payment_id=f.payment_id WHERE f.ticket_id=? ORDER BY p.rowid DESC').all(ticketId).map(r=>String(r.payment_id));
}

// The caller supplies the business-confirmed order of original payment sources.
// Reservations and trustworthy receipts share this table, so retries cannot use
// money already promised by another refund.
export function allocateTicketRefund(db:DatabaseSync,order:BusOrder,ticket:BusTicket,parentId:string,amountFen:number,kind:'CORRECTION'|'BUS'|'SUSPENSION'|'CARE',paymentOrder:string[]):RefundIntent[] {
 seedTicketFunding(db,order,ticket);
 if(!Number.isSafeInteger(amountFen)||amountFen<0)throw new ConflictException('退还金额无效');
 let remaining=amountFen;const intents:RefundIntent[]=[];
 for(const paymentId of paymentOrder){
  if(!remaining)break;
  const fund=db.prepare('SELECT amount_fen FROM ticket_funding WHERE ticket_id=? AND payment_id=?').get(ticket.id,paymentId);if(!fund)continue;
  const reserved=Number(db.prepare('SELECT COALESCE(SUM(amount_fen),0) n FROM ticket_money_refunds WHERE ticket_id=? AND payment_id=?').get(ticket.id,paymentId)!.n);
  const legacy=db.prepare("SELECT body FROM bus_refunds WHERE order_id=? AND json_extract(body,'$.state')='SUCCEEDED' AND json_extract(body,'$.intents') IS NULL AND json_extract(body,'$.intent.paymentId')=?").all(order.id,paymentId).reduce((n,row)=>n+(JSON.parse(String(row.body)).lines as {ticketId:string;refundFen:number}[]).filter(l=>l.ticketId===ticket.id).reduce((v,l)=>v+l.refundFen,0),0);
  const amount=Math.min(remaining,Number(fund.amount_fen)-reserved-legacy);if(amount<=0)continue;
  const paid=db.prepare('SELECT * FROM payment_receipts WHERE payment_id=? AND order_id=?').get(paymentId,order.id);if(!paid)throw new ConflictException('原路退款收款记录不存在');
  const id=parentId+'-'+ticket.id+'-'+intents.length,intent:RefundIntent={id,orderId:order.id,paymentId,paymentTransactionId:String(paid.transaction_id),amountFen:amount,currency:'CNY',mode:'LOCAL_SIMULATION'};
  db.prepare('INSERT INTO ticket_money_refunds VALUES(?,?,?,?,?,?,?)').run(id,parentId,ticket.id,paymentId,amount,kind,JSON.stringify(intent));intents.push(intent);remaining-=amount;
 }
 if(remaining)throw new ConflictException('该票原交易可退金额不足，须人工核对');return intents;
}

export function commitMoneyRefund(db:DatabaseSync,result:RefundResult) {
 if(result.state!=='SUCCEEDED'||!result.transactionId||!result.succeededAt||!Number.isFinite(Date.parse(result.succeededAt)))throw new ConflictException('退款成功凭证不完整');
 const old=db.prepare('SELECT * FROM refund_receipts WHERE refund_id=? OR transaction_id=?').get(result.id,result.transactionId);
 if(old){if(old.refund_id!==result.id||old.transaction_id!==result.transactionId||old.payment_id!==result.paymentId||old.amount_fen!==result.amountFen)throw new ConflictException('退款凭证冲突');return;}
 const paid=db.prepare('SELECT amount_fen FROM payment_receipts WHERE payment_id=?').get(result.paymentId);
 const total=Number(db.prepare('SELECT COALESCE(SUM(amount_fen),0) n FROM refund_receipts WHERE payment_id=?').get(result.paymentId)!.n);
 if(!paid||total+result.amountFen>Number(paid.amount_fen))throw new ConflictException('退款超出原收款');
 db.prepare('INSERT INTO refund_receipts VALUES(?,?,?,?,?)').run(result.id,result.transactionId,result.paymentId,result.amountFen,JSON.stringify(result));
}
