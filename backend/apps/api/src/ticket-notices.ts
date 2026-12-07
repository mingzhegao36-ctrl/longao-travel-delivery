import type {DatabaseSync} from 'node:sqlite';
import {operationMessage} from './operations-policy.js';
// Only persisted in-app notices. No network, subscription consent or external delivery.
export function ticketNotice(db:DatabaseSync,orderId:string,eventKey:string,title:string,body:string){
 if(!db.isTransaction)throw Error('票务消息须与业务结果同事务');
 const row=db.prepare('SELECT owner_id,body FROM bus_orders WHERE id=?').get(orderId);if(!row)throw Error('票务消息缺少所属订单');
 const order=JSON.parse(String(row.body));operationMessage(db,String(row.owner_id),'ticket:'+eventKey,title,'订单 '+order.orderNo+'：'+body+'（本地模拟结果）');
}
