import {BadRequestException} from '@nestjs/common';
export const subscriptionAppId='wx4eea59a2b7f7596b';
export const subscriptionTemplates={
 BUS_PURCHASE:{id:'R1nw2lUnnXiAMr14OzugC9gWD_Da4bS82lmt6RPuX4Q',title:'汽车票购票成功通知',labels:{character_string1:'订单号',thing17:'线路',date3:'出发时间',thing8:'上车点',thing9:'下车站'}},
 BUS_REFUND:{id:'L7RoQxLnFikYYYV4CvEqCIYWKwDUEcPS6MrBj2cM2yA',title:'汽车票退票成功通知',labels:{character_string1:'订单号',number2:'退票数量',amount8:'退款金额',amount12:'退票手续费',date10:'退款时间'}},
} as const;
export type SubscriptionKind=keyof typeof subscriptionTemplates;
export const subscriptionKinds=Object.keys(subscriptionTemplates) as SubscriptionKind[];
type Common={eventId:string;ownerId:string;orderNo:string;source:'WECHAT_CONFIRMED'|'LOCAL_SIMULATION';};
export type SubscriptionEvent=Common & (
 {kind:'BUS_PURCHASE';state:'TICKETED';route:string;departureAt:string;boarding:string;destination:string}|
 {kind:'BUS_REFUND';state:'REFUNDED';ticketCount:number;refundFen:number;feeFen:number;refundedAt:string}
);
function bad():never{throw new BadRequestException('通知事实或模板字段无效');}
function text(v:unknown,max:number){if(typeof v!=='string'||!v.trim()||/[\r\n\x00-\x1f]/.test(v)||[...v].length>max)bad();return v as string;}
function date(v:unknown){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(v)||!Number.isFinite(Date.parse(v)))bad();return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(v as string));}
function money(n:number){if(!Number.isSafeInteger(n)||n<0||n>999999999)bad();return (n/100).toFixed(2)+'元';}
export function subscriptionPayload(event:SubscriptionEvent){
 if(!event||!subscriptionKinds.includes(event.kind)||event.source!=='WECHAT_CONFIRMED')bad();
 text(event.eventId,100);text(event.ownerId,64);
 // Never truncate identifiers. Upstream producers must use a stable display order number <=32 chars.
 const no=text(event.orderNo,32);if(!/^[A-Za-z0-9_-]+$/.test(no))bad();
 let values:Record<string,string>;
 if(event.kind==='BUS_PURCHASE'){
  if(event.state!=='TICKETED')bad();
  values={character_string1:no,thing17:text(event.route,20),date3:date(event.departureAt),thing8:text(event.boarding,20),thing9:text(event.destination,20)};
 }else{
  if(event.state!=='REFUNDED'||!Number.isInteger(event.ticketCount)||event.ticketCount<1||event.ticketCount>9)bad();
  values={character_string1:no,number2:String(event.ticketCount),amount8:money(event.refundFen),amount12:money(event.feeFen),date10:date(event.refundedAt)};
 }
 return {template_id:subscriptionTemplates[event.kind].id,page:'pages/orders/index',data:Object.fromEntries(Object.entries(values).map(([key,value])=>[key,{value}]))};
}
