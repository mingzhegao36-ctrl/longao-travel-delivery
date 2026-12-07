import {ConflictException,NotFoundException} from '@nestjs/common';
import type {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
export function ensureOperations(db:DatabaseSync){db.exec(`
 CREATE TABLE IF NOT EXISTS ops_merchants(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL UNIQUE,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS ops_resources(id TEXT PRIMARY KEY,merchant_id TEXT NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS ops_support(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS ops_messages(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,event_key TEXT NOT NULL UNIQUE,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS ops_coupons(id TEXT PRIMARY KEY,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS ops_coupon_claims(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,coupon_id TEXT NOT NULL,order_id TEXT UNIQUE,body TEXT NOT NULL,UNIQUE(owner_id,coupon_id));
 CREATE TABLE IF NOT EXISTS ops_content(id TEXT PRIMARY KEY,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS ops_requests(actor_id TEXT NOT NULL,request_key TEXT NOT NULL,payload_hash TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(actor_id,request_key));
 CREATE TABLE IF NOT EXISTS ops_events(seq INTEGER PRIMARY KEY,actor_id TEXT NOT NULL,action TEXT NOT NULL,item_id TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT NOT NULL);
 `);}
export function merchantStatus(db:DatabaseSync,id:string){ensureOperations(db);const r=db.prepare('SELECT body FROM ops_merchants WHERE id=?').get(id);return r?JSON.parse(String(r.body)).state as string:undefined;}
export function requireOperatingMerchant(db:DatabaseSync,id:string){const state=merchantStatus(db,id);if(state&&state!=='APPROVED')throw new ConflictException('商家未获批准或已停用');return state;}
export interface OperatingResource {id:string;version:number;merchantId:string;kind:'STORE'|'VEHICLE'|'DRIVER';name:string;capacity:number;enabled:boolean;accountDriverId?:string;dispatchVehicleId?:string;plate?:string;location?:string;qualificationSummary?:string;blocks:{startAt:string;endAt:string}[]}
export function requireResource(db:DatabaseSync,id:string,merchantId:string,kind:string,startAt:string,endAt:string):OperatingResource {ensureOperations(db);if(!Number.isFinite(Date.parse(startAt))||!Number.isFinite(Date.parse(endAt))||Date.parse(startAt)>=Date.parse(endAt))throw new ConflictException('预订资源时间无效');const row=db.prepare('SELECT body FROM ops_resources WHERE id=?').get(id);if(!row)throw new NotFoundException('资源不存在');const r=JSON.parse(String(row.body)) as OperatingResource;requireOperatingMerchant(db,merchantId);if(r.merchantId!==merchantId||r.kind!==kind||!r.enabled||r.blocks.some(b=>Date.parse(b.startAt)<Date.parse(endAt)&&Date.parse(b.endAt)>Date.parse(startAt)))throw new ConflictException('资源归属、状态或可用时间不符');
 const dispatchId=kind==='VEHICLE'?r.dispatchVehicleId:kind==='DRIVER'?r.accountDriverId:undefined;if(dispatchId){const bound=db.prepare('SELECT body FROM dispatch_resources WHERE kind=? AND id=?').get(kind==='VEHICLE'?'vehicles':'drivers',dispatchId);if(!bound&&kind==='VEHICLE')throw new ConflictException('关联直通车车辆已失效');if(bound){const b=JSON.parse(String(bound.body));if(b.merchantId!==merchantId||!b.enabled||(kind==='VEHICLE'&&b.plate!==r.plate)||(b.unavailable||[]).some((x:{startAt:string;endAt:string})=>Date.parse(x.startAt)<Date.parse(endAt)&&Date.parse(x.endAt)>Date.parse(startAt)))throw new ConflictException('关联直通车资源归属、状态或可用时间不符');}}
 return r;}
export function operationMessage(db:DatabaseSync,ownerId:string,eventKey:string,title:string,body:string){ensureOperations(db);const id=createHash('sha256').update(eventKey).digest('hex');db.prepare('INSERT OR IGNORE INTO ops_messages VALUES(?,?,?,?)').run(id,ownerId,eventKey,JSON.stringify({id,title,body,state:'UNREAD',channel:'IN_APP',createdAt:new Date().toISOString()}));}
export function consumeCoupon(db:DatabaseSync,ownerId:string,claimId:string,orderId:string,baseFen:number){
 if(!db.isTransaction)throw Error('优惠使用必须与订单同事务');ensureOperations(db);if(!Number.isSafeInteger(baseFen)||baseFen<0)throw new ConflictException('订单金额无效');
 const row=db.prepare('SELECT * FROM ops_coupon_claims WHERE id=? AND owner_id=?').get(claimId,ownerId);if(!row)throw new NotFoundException('优惠券不存在或不属于本人');const claim=JSON.parse(String(row.body));if(row.order_id){if(row.order_id===orderId)return claim.discountFen;throw new ConflictException('优惠券已用于其他订单');}
 const coupon=JSON.parse(String(db.prepare('SELECT body FROM ops_coupons WHERE id=?').get(row.coupon_id)!.body));if(!coupon.enabled||Date.parse(coupon.expiresAt)<=Date.now()||baseFen<coupon.minSpendFen)throw new ConflictException('优惠券已过期、停用或未满门槛');
 const discountFen=Math.min(coupon.discountFen,baseFen);claim.state='USED';claim.discountFen=discountFen;claim.usedAt=new Date().toISOString();db.prepare('UPDATE ops_coupon_claims SET order_id=?,body=? WHERE id=? AND order_id IS NULL').run(orderId,JSON.stringify(claim),claimId);return discountFen;
}
