import {ConflictException,Inject,Injectable} from '@nestjs/common';
import {CatalogService} from './catalog.service.js';
export interface RefundIntent {id:string;orderId:string;paymentId:string;paymentTransactionId:string;amountFen:number;currency:'CNY';mode:'LOCAL_SIMULATION'}
export interface RefundResult extends RefundIntent {state:'ABSENT'|'PROCESSING'|'SUCCEEDED';transactionId?:string;succeededAt?:string}
export interface RefundGateway {ensure(intent:RefundIntent):Promise<RefundResult>;query(intent:RefundIntent):Promise<RefundResult>}
// An independent persistent local authority; never calls a real payment provider.
@Injectable()
export class LocalRefundGateway implements RefundGateway {
  constructor(@Inject(CatalogService) private readonly catalog:CatalogService){}
  async ensure(intent:RefundIntent):Promise<RefundResult>{return this.catalog.transaction(db=>{
    const old=db.prepare('SELECT body FROM local_refund_gateway WHERE id=?').get(intent.id);
    if(old){const r=JSON.parse(String(old.body)) as RefundResult;if(!this.matches(intent,r))throw new ConflictException('退款单号对应不同交易或金额');return r;}
    const paid=db.prepare('SELECT * FROM payment_receipts WHERE payment_id=? AND transaction_id=? AND order_id=?').get(intent.paymentId,intent.paymentTransactionId,intent.orderId);
    const occupied=Number(db.prepare('SELECT COALESCE(SUM(amount_fen),0) total FROM local_refund_gateway WHERE payment_id=?').get(intent.paymentId)!.total);
    if(!paid||paid.currency!==intent.currency||paid.mode!==intent.mode||!Number.isSafeInteger(intent.amountFen)||intent.amountFen<0||occupied+intent.amountFen>Number(paid.amount_fen))throw new ConflictException('退款原交易或可退额度不符');
    const result:RefundResult={...intent,state:'PROCESSING'};
    db.prepare('INSERT INTO local_refund_gateway VALUES(?,?,?,?)').run(intent.id,intent.paymentId,intent.amountFen,JSON.stringify(result));return result;
  });}
  async query(intent:RefundIntent):Promise<RefundResult>{return this.catalog.transaction(db=>{const row=db.prepare('SELECT body FROM local_refund_gateway WHERE id=?').get(intent.id);return row?JSON.parse(String(row.body)):{...intent,state:'ABSENT'};});}
  async simulateSuccess(intent:RefundIntent):Promise<RefundResult>{return this.catalog.transaction(db=>{
    const row=db.prepare('SELECT body FROM local_refund_gateway WHERE id=?').get(intent.id);if(!row)throw new ConflictException('请先执行本地退款');
    const result=JSON.parse(String(row.body)) as RefundResult;if(!this.matches(intent,result))throw new ConflictException('退款单不一致');
    if(result.state==='SUCCEEDED')return result;
    result.state='SUCCEEDED';result.transactionId='SIM-REFUND-'+intent.id;result.succeededAt=new Date().toISOString();
    db.prepare('UPDATE local_refund_gateway SET body=? WHERE id=?').run(JSON.stringify(result),intent.id);return result;
  });}
  matches(a:RefundIntent,b:RefundResult){return (['id','orderId','paymentId','paymentTransactionId','amountFen','currency','mode'] as const).every(k=>a[k]===b[k]);}
}
