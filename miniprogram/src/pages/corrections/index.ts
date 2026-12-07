import {ApiError,message,request,token,openLogin} from '../../utils/session';
import {chinaTime,newRequestKey} from '../../utils/bus-orders';
import {price} from '../../utils/catalog';
type Person={name:string;documentType:string;documentNumberMasked?:string;birthDate:string};
type Correction={id:string;orderId:string;ticketId:string;version:number;state:string;before:Person;proposed:Person;differenceFen:number;deadline:string;reason:string;reviewReason?:string;evidenceSummary?:string;reviewedBy?:string;createdAt:string;money?:{kind:string;state:string;amountFen:number;error?:string;paidAt?:string}};
type Board={actorId:string;user:boolean;canReview:boolean;canExecute?:boolean;corrections:Correction[]};
type Ticket={id:string;version:number;person:Person;unavailable:string};
type Quote={priceToken:string;differenceFen:number;needsCoordination:boolean;proposed:Person;deadline:string};
const stateNames:Record<string,string>={PENDING:'待客服核验',VERIFICATION_REQUIRED:'待核实同一乘客',COORDINATION:'陪同资格待协调',PRICE_DIFFERENCE:'待客服重新核验差价',AWAITING_PAYMENT:'待补齐差价 · 暂不可检票',MANUAL:'需客服处理 · 暂不可检票',APPLIED:'更正已生效'};
const documentTypes=['CN_ID','HK_ID','MO_ID','TW_ID','PASSPORT'],documentLabels=['居民身份证','香港身份证','澳门身份证','台湾身份证','海外护照'];
const storage=(actor:string)=>'longao.correction.local.v1:'+actor;
Page({
 _epoch:0,orderId:'',
 data:{loading:false,busy:false,error:'',needsLogin:false,board:null as Board|null,rows:[] as (Correction&{stateText:string})[],tickets:[] as Ticket[],selected:null as Ticket|null,documentLabels,documentIndex:0,name:'',documentNumber:'',birthDate:'',reason:'',quote:null as Quote|null,delta:'',detail:null as Correction|null,detailState:'',detailDeadline:'',evidenceSummary:'',reviewReason:'',events:[] as {actor_id:string;action:string;created_at:string}[],pending:null as {requestKey:string;orderId:string}|null,uncertainReview:false},
 onLoad(q:Record<string,string|undefined>){this.orderId=q.orderId||'';},
 onShow(){void this.load();},
 onHide(){this._epoch++;this.setData({board:null,rows:[],tickets:[],selected:null,name:'',documentNumber:'',birthDate:'',reason:'',quote:null,detail:null,evidenceSummary:'',reviewReason:'',events:[],busy:false,pending:null});},
 onUnload(){this.onHide();},
 async load(){
  const epoch=++this._epoch,session=token();this.setData({loading:true,busy:false,error:'',needsLogin:!session,board:null,rows:[],tickets:[],selected:null,quote:null,detail:null,name:'',documentNumber:'',birthDate:'',reason:'',evidenceSummary:'',reviewReason:'',events:[],pending:null,uncertainReview:false});
  if(!session){this.setData({loading:false});return;}
  try{const board=await request<Board>('/corrections');if(epoch!==this._epoch||session!==token())return;
   const saved=wx.getStorageSync(storage(board.actorId)),pending=board.user&&saved&&typeof saved.requestKey==='string'&&typeof saved.orderId==='string'?saved:null;
   this.setData({board,rows:board.corrections.map(r=>({...r,stateText:stateNames[r.state]||r.state})),pending});
   if(board.user&&this.orderId){const result=await request<{tickets:Ticket[]}>(`/corrections/orders/${encodeURIComponent(this.orderId)}`);if(epoch===this._epoch&&session===token())this.setData({tickets:result.tickets});}
  }catch(e){if(epoch===this._epoch&&session===token())this.setData({error:message(e),needsLogin:e instanceof ApiError&&e.status===401});}
  finally{if(epoch===this._epoch&&session===token())this.setData({loading:false});}
 },
 choose(e:WechatMiniprogram.BaseEvent){if(this.data.busy||this.data.pending)return;const selected=this.data.tickets.find(t=>t.id===e.currentTarget.dataset.id);if(!selected||selected.unavailable)return;this.setData({selected,name:selected.person.name,documentIndex:documentTypes.indexOf(selected.person.documentType),documentNumber:'',birthDate:selected.person.birthDate,quote:null,detail:null,error:''});},
 input(e:WechatMiniprogram.Input){if(this.data.busy||this.data.pending)return;const field=String(e.currentTarget.dataset.field);if(['name','documentNumber','birthDate','reason','evidenceSummary','reviewReason'].includes(field))this.setData({[field]:e.detail.value,quote:null});},
 document(e:WechatMiniprogram.PickerChange){if(this.data.busy||this.data.pending)return;const i=Number(e.detail.value);if(i>=0&&i<documentTypes.length)this.setData({documentIndex:i,documentNumber:'',birthDate:'',quote:null});},
 payload(){return {ticketId:this.data.selected!.id,ticketVersion:this.data.selected!.version,proposed:{name:this.data.name,documentType:documentTypes[this.data.documentIndex],documentNumber:this.data.documentNumber,birthDate:this.data.birthDate}};},
 async quote(){
  if(this.data.busy||this.data.pending||!this.data.board?.user||!this.data.selected)return;
  const epoch=this._epoch,session=token();this.setData({busy:true,error:'',quote:null});
  try{const q=await request<Quote>(`/corrections/orders/${encodeURIComponent(this.orderId)}/quote`,'POST',this.payload());if(epoch===this._epoch&&session===token())this.setData({quote:q,delta:price(Math.abs(q.differenceFen))});}
  catch(e){if(epoch===this._epoch&&session===token())this.setData({error:message(e)});}finally{if(epoch===this._epoch&&session===token())this.setData({busy:false});}
 },
 present(r:Correction){this.setData({detail:r,detailState:stateNames[r.state]||r.state,detailDeadline:chinaTime(r.deadline),delta:price(Math.abs(r.differenceFen)),quote:null,selected:null,name:'',documentNumber:'',birthDate:'',reason:'',evidenceSummary:'',reviewReason:'',uncertainReview:false,rows:[{...r,stateText:stateNames[r.state]||r.state},...this.data.rows.filter(x=>x.id!==r.id)]});},
 async submit(){
  if(this.data.busy||this.data.pending||!this.data.board?.user||!this.data.quote||!this.data.selected)return;
  const epoch=this._epoch,session=token(),actor=this.data.board.actorId,payload={...this.payload(),reason:this.data.reason,priceToken:this.data.quote.priceToken,requestKey:newRequestKey()},orderId=this.orderId;
  this.setData({busy:true,error:''});let sent=false;
  try{const confirm=await wx.showModal({title:'确认申请同人纠错',content:'提交后该乘客暂停检票，陪同儿童也可能暂不可检票。仅能更正同一乘客；需补款时须付清才可生效，退差价不等于已经到账。'});if(!confirm.confirm||epoch!==this._epoch||session!==token())return;
   const pending={requestKey:payload.requestKey,orderId};wx.setStorageSync(storage(actor),pending);this.setData({pending});sent=true;
   const r=await request<Correction>(`/corrections/orders/${encodeURIComponent(orderId)}/apply`,'POST',payload);if(epoch!==this._epoch||session!==token())return;
   wx.removeStorageSync(storage(actor));this.setData({pending:null});this.present(r);
  }catch(e){if(epoch===this._epoch&&session===token()){if(e instanceof ApiError&&e.status>=400&&e.status<500){wx.removeStorageSync(storage(actor));this.setData({pending:null,quote:null});}this.setData({error:message(e)+(sent?'；请查询原申请结果后再操作。':'')});}}
  finally{if(epoch===this._epoch&&session===token())this.setData({busy:false});}
 },
 async recover(){if(this.data.busy||!this.data.pending||!this.data.board?.user)return;const epoch=this._epoch,session=token(),pending=this.data.pending,actor=this.data.board.actorId;this.setData({busy:true,error:''});try{const result=await request<{correction:Correction|null}>(`/corrections/requests/${encodeURIComponent(pending.requestKey)}`);if(epoch!==this._epoch||session!==token())return;wx.removeStorageSync(storage(actor));this.orderId=pending.orderId;this.setData({pending:null});if(result.correction)this.present(result.correction);else this.setData({error:'未查到已受理申请，请刷新票券后重新核对。',quote:null});}catch(e){if(epoch===this._epoch&&session===token())this.setData({error:message(e)});}finally{if(epoch===this._epoch&&session===token())this.setData({busy:false});}},
 async open(e:WechatMiniprogram.BaseEvent){if(!this.data.busy&&!this.data.pending)await this.detail(String(e.currentTarget.dataset.id));},
 async refreshDetail(){if(this.data.detail&&!this.data.busy)await this.moneyAction('recover');},
 async detail(id:string){const epoch=this._epoch,session=token();this.setData({busy:true,error:''});try{const res=await request<{correction:Correction;events:{actor_id:string;action:string;created_at:string}[]}>(`/corrections/${encodeURIComponent(id)}`);if(epoch===this._epoch&&session===token()){this.present(res.correction);this.setData({events:res.events});}}catch(e){if(epoch===this._epoch&&session===token())this.setData({error:message(e)});}finally{if(epoch===this._epoch&&session===token())this.setData({busy:false});}},
 async review(e:WechatMiniprogram.BaseEvent){if(this.data.busy||this.data.uncertainReview||!this.data.board?.canReview||!this.data.detail||this.data.detail.state==='APPLIED'||this.data.detail.money)return;const epoch=this._epoch,session=token(),r=this.data.detail,body={version:r.version,samePerson:e.currentTarget.dataset.same==='yes',evidenceSummary:this.data.evidenceSummary,reason:this.data.reviewReason};this.setData({busy:true,error:''});let sent=false;try{const confirmation=await wx.showModal({title:'确认核验记录',content:body.samePerson?'确认已通过线上核验，属于同一乘客。需补款则等待付清；需退差价则更正生效并发起原路退款，不等于到账。':'无法核实同一人，保留待核实及检票限制。'});if(!confirmation.confirm||epoch!==this._epoch||session!==token())return;sent=true;const result=await request<Correction>(`/corrections/${encodeURIComponent(r.id)}/review`,'POST',body);if(epoch===this._epoch&&session===token())this.present(result);}catch(e){if(epoch===this._epoch&&session===token())this.setData({error:message(e)+(sent?'；请查询原申请结果。':''),uncertainReview:sent});}finally{if(epoch===this._epoch&&session===token())this.setData({busy:false});}},
 async moneyAction(action:'recover'|'simulate-pay'|'simulate-refund'){
  const r=this.data.detail,b=this.data.board;if(this.data.busy||!r||!b)return;
  if(action==='simulate-pay'&&(!b.user||r.state!=='AWAITING_PAYMENT'||r.money?.kind!=='PAYMENT'))return;
  if(action==='simulate-refund'&&(!b.canExecute||r.money?.kind!=='REFUND'||r.money.state==='SUCCEEDED'))return;
  const epoch=this._epoch,session=token();this.setData({busy:true,error:''});
  try{if(action!=='recover'){const c=await wx.showModal({title:action==='simulate-pay'?'本地模拟补款':'本地模拟退差价成功',content:'仅模拟资金结果，不会发生真实扣款或退款。'});if(!c.confirm||epoch!==this._epoch||session!==token())return;}
   const result=await request<{correction:Correction;events:{actor_id:string;action:string;created_at:string}[]}>(`/corrections/${encodeURIComponent(r.id)}/${action}`,'POST');if(epoch===this._epoch&&session===token()){this.present(result.correction);this.setData({events:result.events});}
  }catch(e){if(epoch===this._epoch&&session===token())this.setData({error:message(e)+'；资金结果未知时请查询原申请，不要另建付款单。'});}finally{if(epoch===this._epoch&&session===token())this.setData({busy:false});}
 },
 pay(){return this.moneyAction('simulate-pay');},refund(){return this.moneyAction('simulate-refund');},
 login(){openLogin();},orders(){wx.switchTab({url:'/pages/orders/index'});}
});
