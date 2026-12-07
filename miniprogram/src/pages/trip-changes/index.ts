import {request,token,message,ApiError,openLogin} from '../../utils/session';
import {newRequestKey,chinaTime} from '../../utils/bus-orders';
interface Person {id:string;orderId:string;orderNo:string;label:string;from:string;to:string;until:string;choice:string|null;choiceVersion:number;canAccept:boolean;canRespond:boolean;choiceText?:string;untilText?:string}
interface Item {id:string;reason:string;status:string;statusText?:string;version:number;stale:boolean;changes:{key:string;label:string;before:string;after:string}[];recipients:Person[];canReview:boolean;canCancel:boolean;notice:string;counts:{total:number;pending:number;accepted:number;contact:number;refundRequested:number}|null;events:{action:string;note:string;at:string;choice?:string}[]}
const choices:Record<string,string>={ACCEPT:'愿意按方案出行',CONTACT:'需要协调',REFUND_REQUEST:'希望退票（待协调）'};
const states:Record<string,string>={PENDING_REVIEW:'待调度审核',COLLECTING:'意向收集中',REJECTED:'已驳回',CANCELLED:'已撤回',EXECUTED:'本地容量已执行'};
Page({
 prepare(){const item=this.data.selected;if(this.data.role==='ADMIN'&&item&&!this.data.busy&&!this.pending&&token()===this.session)wx.navigateTo({url:'/pages/trip-readiness/index?id='+encodeURIComponent(item.id)});},
 tripId:'',epoch:0,session:'',pending:null as {path:string;body:Record<string,unknown>}|null,
 data:{loading:false,busy:false,ready:false,needsLogin:false,error:'',notice:'',role:'',items:[] as Item[],selected:null as Item|null,note:'',acknowledged:false,hasPending:false,draftId:'',draftReason:'',draftChanges:[] as Item['changes']},
 onLoad(q:Record<string,string|undefined>){this.tripId=q.trip||'';this.setData({draftId:q.draft||''});},onShow(){void this.load();},
 onHide(){this.epoch++;this.setData({items:[],selected:null,ready:false,busy:false,loading:false,acknowledged:false});},onUnload(){this.onHide();this.pending=null;},login(){openLogin();},
 decorate(item:Item):Item{return {...item,statusText:states[item.status]||item.status,events:item.events.map(e=>({...e,choice:e.choice?choices[e.choice]:undefined})),recipients:item.recipients.map(p=>({...p,untilText:chinaTime(p.until),choiceText:p.choice?choices[p.choice]:'尚未回应'}))};},
 async load(){if(this.data.busy)return;const t=token(),epoch=++this.epoch;if(t!==this.session){this.pending=null;this.setData({hasPending:false});}this.session=t;
  this.setData({loading:true,ready:false,error:'',needsLogin:!t,items:[],selected:null,acknowledged:false,draftReason:'',draftChanges:[]});if(!t){this.setData({loading:false});return;}
  try{const r=await request<{role:string;items:Item[]}>('/trip-changes');if(epoch!==this.epoch||t!==token())return;this.setData({role:r.role,items:r.items.map(x=>this.decorate(x)),ready:true});
   if(this.data.draftId&&r.role==='ADMIN'){
    const c=await request<{trips:{id:string}[]}>('/catalog/admin');if(epoch!==this.epoch||t!==token())return;
    // The origin carries only identifiers. Fetch the saved preview again before submitting.
    const tripId=this.tripId;if(!tripId||!c.trips.some(x=>x.id===tripId))throw Error('请从草稿列表重新进入');
    const draft=await request<{plan:{preview:{proposal:{reason:string};changes:Item['changes']}}}>(`/catalog/admin/trips/${encodeURIComponent(tripId)}/change-plans/${encodeURIComponent(this.data.draftId)}`);if(epoch!==this.epoch||t!==token())return;this.setData({draftReason:draft.plan.preview.proposal.reason,draftChanges:draft.plan.preview.changes});
   }
  }catch(e){if(epoch===this.epoch&&t===token())this.setData({error:message(e),needsLogin:e instanceof ApiError&&e.status===401});}finally{if(epoch===this.epoch)this.setData({loading:false});}
 },
 select(e:WechatMiniprogram.BaseEvent){if(this.data.busy||this.pending||!this.data.ready||token()!==this.session)return;const item=this.data.items.find(x=>x.id===e.currentTarget.dataset.id);if(item)this.setData({selected:item,note:'',acknowledged:false,error:'',notice:''});},
 note(e:WechatMiniprogram.Input){if(!this.data.busy&&!this.pending)this.setData({note:e.detail.value});},
 acknowledge(e:WechatMiniprogram.CheckboxGroupChange){if(!this.data.busy&&!this.pending)this.setData({acknowledged:e.detail.value.includes('yes')});},
 async submit(){if(!this.data.draftReason)return;await this.send('/trip-changes/'+encodeURIComponent(this.data.draftId)+'/submit',{});},
 async review(e:WechatMiniprogram.BaseEvent){const item=this.data.selected;if(!item?.canReview)return;await this.send('/trip-changes/'+item.id+'/review',{version:item.version,decision:e.currentTarget.dataset.decision,note:this.data.note});},
 async cancel(){const item=this.data.selected;if(!item?.canCancel)return;await this.send('/trip-changes/'+item.id+'/cancel',{version:item.version,note:this.data.note});},
 async choose(e:WechatMiniprogram.BaseEvent){const item=this.data.selected,p=item?.recipients.find(x=>x.id===e.currentTarget.dataset.id);if(!item||!p?.canRespond||!this.data.acknowledged)return;await this.send('/trip-changes/'+item.id+'/choices',{recipientId:p.id,choiceVersion:p.choiceVersion,choice:e.currentTarget.dataset.choice,acknowledged:true});},
 async retry(){if(this.pending)await this.send(this.pending.path,this.pending.body,true);},
 async send(path:string,body:Record<string,unknown>,retry=false){if(!this.data.ready||this.data.busy||token()!==this.session||(!retry&&this.pending))return;const epoch=++this.epoch,t=token();this.pending??={path,body:{...body,requestKey:newRequestKey()}};this.setData({busy:true,hasPending:true,error:'',notice:''});
  try{const result=await request<Item>(this.pending.path,'POST',this.pending.body);if(epoch!==this.epoch||t!==token())return;this.pending=null;const item=this.decorate(result);this.setData({hasPending:false,selected:item,items:[item,...this.data.items.filter(x=>x.id!==item.id)],acknowledged:false,notice:'记录已保存；尚未执行班次变更或退款。'});}
  catch(e){if(epoch===this.epoch&&t===token()){if(e instanceof ApiError&&[400,401,403,404,409].includes(e.status)){this.pending=null;this.setData({hasPending:false,ready:false,selected:null});}this.setData({error:message(e)+(this.pending?'；结果未确认，请重试原请求。':'；请刷新后重新核对。')});}}finally{if(epoch===this.epoch)this.setData({busy:false});}
 }
});
