import {request,token,message,ApiError,openLogin} from '../../utils/session';
import {newRequestKey} from '../../utils/bus-orders';
import type {Trip,Route,Station,TripImpact} from '../../utils/catalog';
interface Proposal {routeId:string;routeVersion:number;capacity:number;enabled:boolean;reason:string;stopTimes:{stationId:string;arrivalAt:string;departureAt:string}[]}
interface Preview {previewToken:string;sourceRevision:string;proposal:Proposal;capturedAt:string;changes:{key:string;label:string;before:string;after:string}[];warnings:string[];impact:TripImpact;capacityProjection:{fromId:string;fromName:string;toName:string;proposedCapacity:number;shortfall:number}[]|null}
interface Plan {id:string;parentId:string|null;createdAt:string;preview:Preview}
interface Context {trip:Trip;routes:Route[];stations:Station[];sourceRevision:string;plans:{id:string;reason:string;createdAt:string;stale:boolean}[]}
Page({
 approval(e:WechatMiniprogram.BaseEvent){const id=String(e.currentTarget.dataset.id||'');if(this.data.busy||this.pending||!this.data.plans.some(p=>p.id===id))return;wx.navigateTo({url:'/pages/trip-changes/index?draft='+encodeURIComponent(id)+'&trip='+encodeURIComponent(this.tripId)});},
 tripId:'',epoch:0,session:'',context:null as Context|null,parentId:null as string|null,pending:null as Record<string,unknown>|null,
 data:{loading:false,busy:false,ready:false,needsLogin:false,error:'',notice:'',routes:[] as Route[],routeIndex:0,capacity:'',enabled:false,reason:'',times:[] as {stationId:string;name:string;arrivalAt:string;departureAt:string}[],preview:null as Preview|null,recorded:null as Preview|null,plans:[] as Context['plans'],hasPending:false},
 onLoad(q:Record<string,string|undefined>){this.tripId=q.id||'';},onShow(){void this.load();},
 onHide(){this.epoch++;this.setData({preview:null,recorded:null,busy:false,ready:false});},onUnload(){this.onHide();this.pending=null;this.context=null;},
 login(){openLogin();},
 async load(){if(this.data.busy)return;const epoch=++this.epoch,t=token();
  if(t!==this.session){this.pending=null;this.parentId=null;}this.session=t;this.context=null;
  this.setData({loading:true,ready:false,needsLogin:!t,error:'',preview:null,recorded:null,routes:[],plans:[],times:[],reason:'',capacity:'',hasPending:!!this.pending});
  if(!t){this.setData({loading:false});return;}
  try{const c=await request<Context>(`/catalog/admin/trips/${encodeURIComponent(this.tripId)}/adjustment`);if(epoch!==this.epoch||t!==token())return;this.context=c;this.setData({routes:c.routes,plans:c.plans,ready:true});
   const proposal=this.pending?.proposal as Proposal|undefined;this.setProposal(proposal||{routeId:c.trip.routeId,routeVersion:c.routes.find(r=>r.id===c.trip.routeId)!.version,capacity:c.trip.capacity,enabled:c.trip.enabled,reason:'',stopTimes:c.trip.stopTimes||[]});
   if(!proposal)this.parentId=null;
  }catch(e){if(epoch===this.epoch&&t===token())this.setData({error:message(e),needsLogin:e instanceof ApiError&&e.status===401});}
  finally{if(epoch===this.epoch)this.setData({loading:false});}
 },
 setProposal(p:Proposal){const c=this.context!;const index=c.routes.findIndex(r=>r.id===p.routeId);if(index<0){this.setData({error:'草稿目标线路已不存在，请选择现有线路',routeIndex:-1,times:[],capacity:String(p.capacity),enabled:p.enabled,reason:p.reason});return;}
  this.setData({routeIndex:index,capacity:String(p.capacity),enabled:p.enabled,reason:p.reason,times:c.routes[index].stationIds.map(stationId=>{const s=p.stopTimes.find(s=>s.stationId===stationId);return {stationId,name:c.stations.find(s=>s.id===stationId)?.name||'站点待核对',arrivalAt:s?.arrivalAt.slice(0,16)||'',departureAt:s?.departureAt.slice(0,16)||''};})});
 },
 invalidate(){this.epoch++;this.setData({preview:null,recorded:null,error:'',notice:''});},
 field(e:WechatMiniprogram.Input){if(this.data.busy||this.pending||!this.data.ready)return;const key=String(e.currentTarget.dataset.field);if(!['capacity','reason'].includes(key))return;this.invalidate();this.setData({[key]:e.detail.value});},
 enabled(e:WechatMiniprogram.SwitchChange){if(this.data.busy||this.pending||!this.data.ready)return;this.invalidate();this.setData({enabled:e.detail.value});},
 time(e:WechatMiniprogram.Input){if(this.data.busy||this.pending||!this.data.ready)return;const i=Number(e.currentTarget.dataset.index),key=String(e.currentTarget.dataset.key);if(!this.data.times[i]||!['arrivalAt','departureAt'].includes(key))return;this.invalidate();this.setData({[`times[${i}].${key}`]:e.detail.value});},
 route(e:WechatMiniprogram.PickerChange){if(this.data.busy||this.pending||!this.data.ready)return;const i=Number(e.detail.value),r=this.context?.routes[i];if(!r)return;const old=this.data.times;this.invalidate();this.setData({routeIndex:i,times:r.stationIds.map(stationId=>{const s=old.find(t=>t.stationId===stationId);return {stationId,name:this.context!.stations.find(s=>s.id===stationId)?.name||'站点待核对',arrivalAt:s?.arrivalAt||'',departureAt:s?.departureAt||''};})});},
 proposal():Proposal {const r=this.context!.routes[this.data.routeIndex];if(!/^\d+$/.test(this.data.capacity)||!r)throw Error('请填写整数容量并选择线路');return {routeId:r.id,routeVersion:r.version,capacity:Number(this.data.capacity),enabled:this.data.enabled,reason:this.data.reason,stopTimes:this.data.times.map(s=>({stationId:s.stationId,arrivalAt:s.arrivalAt+':00+08:00',departureAt:s.departureAt+':00+08:00'}))};},
 async compare(){if(!this.context||!this.data.ready||this.data.busy||this.pending||token()!==this.session)return;const epoch=++this.epoch,t=token();this.setData({busy:true,error:'',preview:null,recorded:null,notice:''});
  try{const preview=await request<Preview>(`/catalog/admin/trips/${encodeURIComponent(this.tripId)}/adjustment/preview`,'POST',{sourceRevision:this.context.sourceRevision,proposal:this.proposal()});if(epoch===this.epoch&&t===token())this.setData({preview});}
  catch(e){if(epoch===this.epoch&&t===token())this.setData({error:message(e)});}finally{if(epoch===this.epoch)this.setData({busy:false});}
 },
 async save(){if(!this.context||!this.data.ready||this.data.busy||(!this.pending&&!this.data.preview))return;const t=token();if(t!==this.session)return;
  const epoch=++this.epoch;this.pending??={sourceRevision:this.data.preview!.sourceRevision,proposal:this.data.preview!.proposal,previewToken:this.data.preview!.previewToken,parentId:this.parentId,requestKey:newRequestKey()};
  this.setData({busy:true,hasPending:true,error:'',notice:''});
  try{const saved=await request<{plan:Plan}>(`/catalog/admin/trips/${encodeURIComponent(this.tripId)}/change-plans`,'POST',this.pending);if(epoch!==this.epoch||t!==token())return;
   this.pending=null;this.parentId=saved.plan.id;this.setData({hasPending:false,preview:null,recorded:saved.plan.preview,notice:'草稿已保存，班次尚未变更。继续修改后可预览并另存新稿。',plans:[{id:saved.plan.id,reason:saved.plan.preview.proposal.reason,createdAt:saved.plan.createdAt,stale:false},...this.data.plans.filter(p=>p.id!==saved.plan.id)].slice(0,20)});
  }catch(e){if(epoch===this.epoch&&t===token()){if(e instanceof ApiError&&(e.status===400||e.status===409||e.status===404)){this.pending=null;this.setData({hasPending:false,preview:null});}this.setData({error:message(e)+(this.pending?'；保存结果未确认，请重试原请求。':'；请重新载入或预览。')});}}
  finally{if(epoch===this.epoch)this.setData({busy:false});}
 },
 async open(e:WechatMiniprogram.BaseEvent){if(!this.context||!this.data.ready||this.data.busy||this.pending||token()!==this.session)return;const id=String(e.currentTarget.dataset.id||'');if(!this.data.plans.some(p=>p.id===id))return;const epoch=++this.epoch,t=token();this.setData({busy:true,error:'',preview:null,recorded:null});
  try{const r=await request<{plan:Plan;stale:boolean}>(`/catalog/admin/trips/${encodeURIComponent(this.tripId)}/change-plans/${encodeURIComponent(id)}`);if(epoch!==this.epoch||t!==token())return;this.parentId=r.plan.id;this.setProposal(r.plan.preview.proposal);this.setData({recorded:r.plan.preview,notice:r.stale?'旧稿基线已变化。下方为保存时差异；编辑后须重新预览，原稿保留。':'已打开草稿。下方为保存时差异；修改后须重新预览并另存新稿。'});}
  catch(e){if(epoch===this.epoch&&t===token())this.setData({error:message(e)});}finally{if(epoch===this.epoch)this.setData({busy:false});}
 }
});
