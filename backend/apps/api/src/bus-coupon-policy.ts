import {ConflictException,NotFoundException} from '@nestjs/common';
import type {DatabaseSync} from 'node:sqlite';
import {ensureOperations} from './operations-policy.js';
import type {BusPricing} from './bus-pricing.js';
export const BUS_COUPON_RULE='BUS-PROPORTIONAL-20261119-v1';
export function busCouponDiscount(db:DatabaseSync,owner:string,claimId:string,base:number){
 ensureOperations(db);const row=db.prepare('SELECT * FROM ops_coupon_claims WHERE id=? AND owner_id=?').get(claimId,owner);if(!row)throw new NotFoundException('优惠券不存在或不属于本人');
 const raw=db.prepare('SELECT body FROM ops_coupons WHERE id=?').get(row.coupon_id),coupon=raw?JSON.parse(String(raw.body)):null;
 if(row.order_id||!coupon?.enabled||!Number.isFinite(Date.parse(coupon.expiresAt))||Date.parse(coupon.expiresAt)<=Date.now()||base<coupon.minSpendFen||!Number.isSafeInteger(coupon.discountFen)||coupon.discountFen<=0)throw new ConflictException('优惠券已使用、过期、停用或未满门槛');
 return Math.min(base,coupon.discountFen);
}
// Largest remainder allocation in integer fen; deterministic tie-breaking by passenger id.
export function allocateBusDiscount(pricing:BusPricing,discountFen:number):BusPricing {
 const gross=pricing.totalFen;if(!Number.isSafeInteger(discountFen)||discountFen<0||discountFen>gross)throw new ConflictException('优惠金额无效');
 const parts=pricing.tickets.map((t,i)=>{const n=BigInt(t.unitFareFen)*BigInt(discountFen);return {i,id:t.passengerId,discount:gross?Number(n/BigInt(gross)):0,remainder:gross?Number(n%BigInt(gross)):0};});
 const remainder=discountFen-parts.reduce((s,p)=>s+p.discount,0);[...parts].sort((a,b)=>b.remainder-a.remainder||a.id.localeCompare(b.id)).slice(0,remainder).forEach(p=>p.discount++);
 return {...pricing,grossFen:gross,discountFen,discountRuleVersion:BUS_COUPON_RULE,totalFen:gross-discountFen,tickets:pricing.tickets.map((t,i)=>({...t,grossFareFen:t.unitFareFen,discountFen:parts[i].discount,unitFareFen:t.unitFareFen-parts[i].discount}))};
}
export function releaseUnpaidBusCoupon(db:DatabaseSync,orderId:string){
 if(!db.isTransaction)throw Error('退回优惠券须与可信关单同事务');ensureOperations(db);const row=db.prepare('SELECT id,body FROM ops_coupon_claims WHERE order_id=?').get(orderId);if(!row)return;
 const body=JSON.parse(String(row.body)),coupon=db.prepare('SELECT p.body FROM ops_coupon_claims c JOIN ops_coupons p ON p.id=c.coupon_id WHERE c.id=?').get(row.id);body.state='AVAILABLE';if(coupon)body.discountFen=JSON.parse(String(coupon.body)).discountFen;body.returnedAt=new Date().toISOString();delete body.usedAt;db.prepare('UPDATE ops_coupon_claims SET order_id=NULL,body=? WHERE id=? AND order_id=?').run(JSON.stringify(body),row.id,orderId);
 db.prepare('INSERT INTO ops_events(actor_id,action,item_id,body,created_at) VALUES(?,?,?,?,?)').run('payment-system','BUS_UNPAID_COUPON_RELEASED',row.id,JSON.stringify({orderId}),body.returnedAt);
}
