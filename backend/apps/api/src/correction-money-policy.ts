import {ConflictException} from '@nestjs/common';

// Receipt time and notification time have different meanings. Neither a local
// countdown nor a client-supplied success flag establishes that money was paid.
export function supplementOutcome(approvedAt:string,deadline:string,paidAt:string,observedAt:number) {
 const approved=Date.parse(approvedAt),end=Date.parse(deadline),paid=Date.parse(paidAt);
 if(![approved,end,paid,observedAt].every(Number.isFinite)||approved>=end||paid<approved||paid>observedAt)throw new ConflictException('补款时间凭证无效，须人工核对');
 return paid<end?'APPLY' as const:'MANUAL' as const;
}

export function paymentMatches(a:object,b:object) {
 return ['id','orderId','amountFen','currency','appId','merchantId','deadline'].every(k=>(a as Record<string,unknown>)[k]===(b as Record<string,unknown>)[k]);
}
