import {localPreview,ApiError,message,openLogin,request,token} from '../../utils/session';
import {newRequestKey} from '../../utils/bus-orders';
import { customerServicePhone, dialCustomerService } from '../../utils/customer-service';
type Choice={id:string;name:string};
type Merchant={id:string;name:string;contact:string;state:string;version:number;reviewReason?:string;stateLabel?:string};
type Resource={id:string;version:number;merchantId:string;kind:string;name:string;capacity:number;enabled:boolean;accountDriverId?:string;dispatchVehicleId?:string;plate?:string;location?:string;qualificationSummary?:string;blocks:{startAt:string;endAt:string}[];kindLabel?:string};
type Support={contact?:{state:string;consecutiveFailures:number;nextAt?:string;note:string};contactLabel?:string;contactDue?:boolean;id:string;subject:string;orderId?:string;state:string;version:number;replies:{kind:string;body:string;at:string}[];stateLabel?:string};
type Notice={id:string;title:string;body:string;state:string;createdAt:string};
type Coupon={id:string;name:string;discountFen:number;minSpendFen:number;stock:number;claimed:number;expiresAt:string;amount?:string;minimum?:string;alreadyClaimed?:boolean};
type Claim={id:string;couponId:string;name:string;state:string;discountFen:number;expiresAt:string;amount?:string};
type Content={id:string;version:number;title:string;body:string;published:boolean};
type Metric={business:string;label:string;orders:number;receivedFen:number;refundedFen:number;netFen:number};
type Board={actorId:string;role:string;merchantId?:string;canApply:boolean;canReview:boolean;canManageResources:boolean;canSupport:boolean;canPublish:boolean;canClaim:boolean;merchantChoices:Choice[];driverAccounts:Choice[];dispatchVehicles:(Choice&{merchantId:string;plate:string})[];merchants:Merchant[];resources:Resource[];support:Support[];messages:Notice[];coupons:Coupon[];claims:Claim[];content:Content[];metrics:null|{busOrders:number;localBusCollectedFen:number;localBusRefundedFen:number;localBusNetFen:number;openSupport:number;scope:string;businesses:Metric[]};notice:string};
const labels:Record<string,string>={PENDING:'待审核',APPROVED:'已批准',REJECTED:'未通过',SUSPENDED:'已停用',STORE:'门店',VEHICLE:'车辆',DRIVER:'司机',OPEN:'等待客服',ANSWERED:'客服已回复',CLOSED:'已结案'};
const kinds=['STORE','VEHICLE','DRIVER'];
const cleanForms={merchantName:'',contact:'',reviewReason:'',resourceId:'',resourceVersion:0,resourceName:'',resourceMerchantId:'',resourceKind:'VEHICLE',resourceKindLabel:'车辆',resourceCapacity:'1',resourceEnabled:true,resourceLocation:'',resourceSummary:'',resourcePlate:'',resourceDispatchId:'',resourceDispatchName:'独立车辆，未关联直通车',resourceDriverId:'',resourceDriverName:'请选择司机账号',resourceMerchantName:'请选择所属商家',blocks:[] as {startAt:string;endAt:string}[],blockStart:'',blockEnd:'',supportId:'',supportVersion:0,subject:'',supportBody:'',orderId:'',replyBody:'',contactNote:'',nextContactAt:'',couponName:'',discountYuan:'',minimumYuan:'',couponStock:'',expiresAt:'',contentId:'',contentVersion:0,contentTitle:'',contentBody:'',published:false};
const fields=['merchantName','contact','reviewReason','resourceName','resourcePlate','resourceCapacity','resourceLocation','resourceSummary','blockStart','blockEnd','subject','supportBody','orderId','replyBody','contactNote','nextContactAt','couponName','discountYuan','minimumYuan','couponStock','expiresAt','contentTitle','contentBody'];
const pendingKey=(id:string)=>'longao.operations.pending.v1:'+id;
Page({
 data:{
   local: localPreview(),
    customerServicePhone,
   ...cleanForms,board:null as Board|null,section:'messages',loading:false,busy:false,error:'',notice:'',needsLogin:false,pending:null as null|{requestKey:string;path:string},canRetry:false,publicContent:[] as Content[],uncertain:false,kindLabels:['门店','车辆','司机'],selectedSupport:null as Support|null,netAmount:'',businessMetrics:[] as (Metric&{received:string;refunded:string;net:string})[]},
 epoch:0,
  callCustomerService() {
    dialCustomerService();
  },
 onLoad(options: Record<string, string | undefined>) {
   if (['support', 'resources', 'content'].includes(options.section || '')) {
     this.setData({ section: options.section || 'support' });
   }
 },
 onShow(){void this.load();},
 onHide(){this.epoch++;this.setData({...cleanForms,board:null,selectedSupport:null,businessMetrics:[],netAmount:'',loading:false,busy:false,error:'',notice:'',pending:null,canRetry:false,publicContent:[],uncertain:false});},
 onUnload(){this.onHide();},
 login(){openLogin();},
  feedback() { wx.navigateTo({ url: '/pages/feedback/index' }); },
 async load(){
  if (!this.data.local) {
    const epoch = ++this.epoch;
    this.setData({ loading: true, error: '' });
    try {
      const result = await request<{ content: Content[] }>('/operations/content');
      if (epoch === this.epoch) this.setData({ publicContent: result.content });
    } catch (error) {
      if (epoch === this.epoch) this.setData({ error: message(error) });
    } finally {
      if (epoch === this.epoch) this.setData({ loading: false });
    }
    return;
  }
  const e=++this.epoch,t=token();this.setData({loading:true,error:'',needsLogin:!t,board:null,selectedSupport:null});if(!t){try{const r=await request<{content:Content[]}>('/operations/content');if(e===this.epoch&&!token())this.setData({publicContent:r.content});}catch(err){if(e===this.epoch)this.setData({error:message(err)});}finally{if(e===this.epoch)this.setData({loading:false});}return;}
  try{const board=await request<Board>('/operations');if(e!==this.epoch||token()!==t)return;
   board.merchants=board.merchants.map(x=>({...x,stateLabel:labels[x.state]||x.state}));board.resources=board.resources.map(x=>({...x,kindLabel:labels[x.kind]||x.kind}));board.support=board.support.map(x=>({...x,stateLabel:labels[x.state]||x.state,contactLabel:({CONTACTED:'已登记联系结果',RETRY_DUE:'待再次联系',ESCALATED:'连续失败，待升级接手',ESCALATION_TAKEN:'已接手，继续联系'} as Record<string,string>)[x.contact?.state||'']||'',contactDue:!!x.contact?.nextAt&&Date.parse(x.contact.nextAt)<=Date.now()}));
   board.coupons=board.coupons.map(x=>({...x,amount:(x.discountFen/100).toFixed(2),minimum:(x.minSpendFen/100).toFixed(2),alreadyClaimed:board.claims.some(c=>c.couponId===x.id)}));board.claims=board.claims.map(x=>({...x,amount:(x.discountFen/100).toFixed(2)}));
   const stored:unknown=wx.getStorageSync(pendingKey(board.actorId)),pending=stored&&typeof stored==='object'&&typeof (stored as {requestKey?:unknown}).requestKey==='string'?stored as {requestKey:string;path:string}:null;
    this.setData({
      board, pending, canRetry: false, publicContent: [], uncertain: false,
      kindLabels: board.canPublish ? ['门店', '车辆', '司机'] : ['门店', '车辆'],
      netAmount: board.metrics ? (board.metrics.localBusNetFen / 100).toFixed(2) : '',
      businessMetrics: (board.metrics?.businesses || []).filter(item => item.business === 'BUS').map(item => ({
        ...item,
        received: (item.receivedFen / 100).toFixed(2),
        refunded: (item.refundedFen / 100).toFixed(2),
        net: (item.netFen / 100).toFixed(2),
      })),
    });
  }catch(err){if(e===this.epoch&&t===token())this.setData({error:message(err),needsLogin:err instanceof ApiError&&err.status===401});}finally{if(e===this.epoch)this.setData({loading:false});}
 },
 section(e:WechatMiniprogram.BaseEvent){const section=String(e.currentTarget.dataset.section);if(['messages','resources','support','content'].includes(section))this.setData({section});},
 input(e:WechatMiniprogram.Input){const f=String(e.currentTarget.dataset.field);if(fields.includes(f)&&!this.data.busy)this.setData({[f]:e.detail.value});},
 toggle(e:WechatMiniprogram.SwitchChange){const f=String(e.currentTarget.dataset.field);if(['resourceEnabled','published'].includes(f)&&!this.data.busy)this.setData({[f]:e.detail.value});},
 resourceKind(e:WechatMiniprogram.PickerChange){const index=Number(e.detail.value);if(index>=0&&index<this.data.kindLabels.length&&!this.data.busy)this.setData({resourceKind:kinds[index],resourceKindLabel:this.data.kindLabels[index]});},
 merchantChoice(e:WechatMiniprogram.PickerChange){const m=this.data.board?.merchantChoices[Number(e.detail.value)];if(m&&!this.data.busy)this.setData({resourceMerchantId:m.id,resourceMerchantName:m.name});},
 driverChoice(e:WechatMiniprogram.PickerChange){const d=this.data.board?.driverAccounts[Number(e.detail.value)];if(d&&!this.data.busy)this.setData({resourceDriverId:d.id,resourceDriverName:d.name});},
 vehicleChoice(e:WechatMiniprogram.PickerChange){const v=this.data.board?.dispatchVehicles[Number(e.detail.value)];if(v&&!this.data.busy)this.setData({resourceDispatchId:v.id,resourceDispatchName:v.name,resourcePlate:v.plate});},
 unbindVehicle(){if(this.data.board?.canPublish&&!this.data.busy)this.setData({resourceDispatchId:'',resourceDispatchName:'独立车辆，未关联直通车'});},
 editResource(e:WechatMiniprogram.BaseEvent){const b=this.data.board,r=b?.resources.find(x=>x.id===e.currentTarget.dataset.id);if(!b?.canManageResources||!r||this.data.busy)return;this.setData({resourceId:r.id,resourceVersion:r.version,resourceName:r.name,resourceMerchantId:r.merchantId,resourceMerchantName:b.merchantChoices.find(m=>m.id===r.merchantId)?.name||'所属商家',resourceKind:r.kind,resourceKindLabel:labels[r.kind],resourceCapacity:String(r.capacity),resourceEnabled:r.enabled,resourcePlate:r.plate||'',resourceDispatchId:r.dispatchVehicleId||'',resourceDispatchName:b.dispatchVehicles?.find(v=>v.id===r.dispatchVehicleId)?.name||'独立车辆，未关联直通车',resourceLocation:r.location||'',resourceSummary:r.qualificationSummary||'',resourceDriverId:r.accountDriverId||'',resourceDriverName:b.driverAccounts.find(d=>d.id===r.accountDriverId)?.name||'已由平台绑定',blocks:r.blocks,section:'resources'});},
 newResource(){if(this.data.busy)return;this.setData({resourceId:'',resourceVersion:0,resourceName:'',resourceKind:'VEHICLE',resourceKindLabel:'车辆',resourceCapacity:'1',resourceEnabled:true,resourceLocation:'',resourceSummary:'',resourcePlate:'',resourceDispatchId:'',resourceDispatchName:'独立车辆，未关联直通车',resourceDriverId:'',resourceDriverName:'请选择司机账号',blocks:[]});},
 addBlock(){if(this.data.busy)return;const start=Date.parse(this.data.blockStart),end=Date.parse(this.data.blockEnd);if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end){this.setData({error:'请填写正确的不可用起止时间，如 2030-01-01T08:00:00+08:00'});return;}this.setData({blocks:[...this.data.blocks,{startAt:new Date(start).toISOString(),endAt:new Date(end).toISOString()}],blockStart:'',blockEnd:'',error:''});},
 removeBlock(e:WechatMiniprogram.BaseEvent){if(!this.data.busy)this.setData({blocks:this.data.blocks.filter((_,i)=>i!==Number(e.currentTarget.dataset.index))});},
 async perform(title:string,path:string,body:Record<string,unknown>,creates=false){
  const b=this.data.board;if(!b||this.data.busy||this.data.loading||(this.data.pending&&(!creates||!this.data.canRetry||this.data.pending.path!==path))||this.data.uncertain)return false;const e=this.epoch,t=token();this.setData({busy:true,error:'',notice:''});
  try{const answer=await wx.showModal({title,content:'请核对已填写的信息，确认后提交。',confirmText:'确认提交'});if(!answer.confirm||e!==this.epoch||t!==token())return false;
   const data={...body};if(creates){data.requestKey=this.data.pending?.requestKey||newRequestKey();const pending={requestKey:String(data.requestKey),path};wx.setStorageSync(pendingKey(b.actorId),pending);this.setData({pending,canRetry:false});}
   await request(path,'POST',data);if(e!==this.epoch||t!==token())return false;
   if(creates)wx.removeStorageSync(pendingKey(b.actorId));this.setData({...cleanForms,pending:null,canRetry:false,notice:'已保存，可在当前列表核对。'});await this.load();return true;
  }catch(err){if(e!==this.epoch||t!==token())return false;const unknown=!(err instanceof ApiError)||err.status===0||err.status>=500;
   if(!unknown&&creates){wx.removeStorageSync(pendingKey(b.actorId));this.setData({pending:null,canRetry:false});}this.setData({error:unknown?'结果尚未确定，请先核对原提交结果。':message(err),uncertain:unknown&&!creates});return false;
  }finally{if(e===this.epoch)this.setData({busy:false});else if(this.data.board?.actorId===b.actorId&&t===token())this.setData({busy:false});}
 },
 async recover(){const b=this.data.board,p=this.data.pending;if(!b||!p||this.data.busy)return;const e=this.epoch,t=token();this.setData({busy:true,error:''});try{const r=await request<{found:boolean}>('/operations/requests/'+encodeURIComponent(p.requestKey));if(e!==this.epoch||t!==token())return;if(r.found){wx.removeStorageSync(pendingKey(b.actorId));this.setData({pending:null,canRetry:false,notice:'已查到原提交结果，请核对列表。'});await this.load();}else this.setData({canRetry:true,notice:'未查到原提交，请填写原提交内容重试；继续使用原标识，避免重复创建。'});}catch(err){if(e===this.epoch&&t===token())this.setData({error:message(err)});}finally{if(this.data.board?.actorId===b.actorId&&t===token())this.setData({busy:false});}},
 apply(){if(!this.data.board?.canApply)return;return this.perform('提交入驻申请','/operations/merchants/apply',{name:this.data.merchantName,contact:this.data.contact},true);},
 review(e:WechatMiniprogram.BaseEvent){const b=this.data.board,r=b?.merchants.find(x=>x.id===e.currentTarget.dataset.id),action=String(e.currentTarget.dataset.action);if(!b?.canReview||!r||!['APPROVE','REJECT','SUSPEND'].includes(action))return;return this.perform('确认商家状态变更','/operations/merchants/'+r.id+'/review',{version:r.version,action,reason:this.data.reviewReason});},
 saveResource(){const b=this.data.board;if(!b?.canManageResources)return;return this.perform('保存资源','/operations/resources',{id:this.data.resourceId||undefined,version:this.data.resourceVersion,merchantId:b.role==='MERCHANT'?b.merchantId:this.data.resourceMerchantId,kind:this.data.resourceKind,name:this.data.resourceName,capacity:Number(this.data.resourceCapacity),enabled:this.data.resourceEnabled,location:this.data.resourceLocation,qualificationSummary:this.data.resourceSummary,accountDriverId:this.data.resourceDriverId||undefined,dispatchVehicleId:this.data.resourceDispatchId,plate:this.data.resourcePlate,blocks:this.data.blocks},!this.data.resourceId);},
 openSupport(){if(this.data.board?.role!=='USER')return;return this.perform('提交客服申请','/operations/support',{subject:this.data.subject,body:this.data.supportBody,orderId:this.data.orderId||undefined},true);},
 chooseSupport(e:WechatMiniprogram.BaseEvent){const r=this.data.board?.support.find(x=>x.id===e.currentTarget.dataset.id);if(r&&!this.data.busy)this.setData({selectedSupport:r,supportId:r.id,supportVersion:r.version,replyBody:'',contactNote:'',nextContactAt:''});},
 contact(e:WechatMiniprogram.BaseEvent){const b=this.data.board,r=this.data.selectedSupport,action=String(e.currentTarget.dataset.action);if(!b?.canSupport||!r||r.state==='CLOSED')return;const raw=this.data.nextContactAt,nextAt=raw&&!raw.includes('T')?raw.replace(' ','T')+':00+08:00':raw;return this.perform('登记人工联系结果','/operations/support/'+r.id+'/contact',{version:r.version,action,note:this.data.contactNote,nextAt,requestKey:newRequestKey()});},
 reply(e:WechatMiniprogram.BaseEvent){const b=this.data.board,r=this.data.selectedSupport,close=e.currentTarget.dataset.close===true||e.currentTarget.dataset.close==='true';if(!b||!r||r.state==='CLOSED'||(close&&!b.canSupport)||(!b.canSupport&&b.role!=='USER'))return;return this.perform(close?'回复并结案':'发送回复','/operations/support/'+r.id+'/reply',{version:r.version,body:this.data.replyBody,close});},
 async read(e:WechatMiniprogram.BaseEvent){const b=this.data.board,r=b?.messages.find(x=>x.id===e.currentTarget.dataset.id);if(!b||!r||r.state==='READ'||this.data.busy)return;const epoch=this.epoch,t=token();this.setData({busy:true,error:''});try{await request('/operations/messages/'+r.id+'/read','POST');if(epoch===this.epoch&&t===token())this.setData({board:{...b,messages:b.messages.map(x=>x.id===r.id?{...x,state:'READ'}:x)}});}catch(err){if(epoch===this.epoch&&t===token())this.setData({error:message(err)});}finally{if(epoch===this.epoch)this.setData({busy:false});}},
 createCoupon(){if(!this.data.board?.canPublish)return;const yuan=(v:string)=>/^\d+(\.\d{1,2})?$/.test(v)?Math.round(Number(v)*100):NaN;if(!Number.isSafeInteger(yuan(this.data.discountYuan))||!Number.isSafeInteger(yuan(this.data.minimumYuan))){this.setData({error:'优惠金额和门槛最多保留两位小数。'});return;}return this.perform('创建优惠活动','/operations/coupons',{name:this.data.couponName,discountFen:yuan(this.data.discountYuan),minSpendFen:yuan(this.data.minimumYuan),stock:Number(this.data.couponStock),expiresAt:this.data.expiresAt},true);},
 claim(e:WechatMiniprogram.BaseEvent){const b=this.data.board,c=b?.coupons.find(x=>x.id===e.currentTarget.dataset.id);if(!b?.canClaim||!c||c.alreadyClaimed)return;return this.perform('领取优惠券','/operations/coupons/'+c.id+'/claim',{});},
 editContent(e:WechatMiniprogram.BaseEvent){const b=this.data.board,c=b?.content.find(x=>x.id===e.currentTarget.dataset.id);if(b?.canPublish&&c&&!this.data.busy)this.setData({contentId:c.id,contentVersion:c.version,contentTitle:c.title,contentBody:c.body,published:c.published});},
 newContent(){if(!this.data.busy)this.setData({contentId:'',contentVersion:0,contentTitle:'',contentBody:'',published:false});},
 saveContent(){if(!this.data.board?.canPublish)return;return this.perform(this.data.published?'保存并发布内容':'保存内容草稿','/operations/content',{id:this.data.contentId||undefined,version:this.data.contentVersion,title:this.data.contentTitle,body:this.data.contentBody,published:this.data.published},!this.data.contentId);},
});
