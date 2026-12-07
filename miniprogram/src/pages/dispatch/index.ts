import { message, openLogin, request, token } from '../../utils/session';
interface Choice { id: string; name: string }
interface Resource extends Choice { kind: string; version: number; merchantId: string; enabled: boolean; plate?: string; seats?: number; unavailable: {startAt:string;endAt:string;reason:string}[] }
interface Trip { id:string;version:number;routeId:string;departureAt:string;capacity:number;stopTimes?:{arrivalAt:string;departureAt:string}[] }
interface Config {tripId:string;version:number;mode:string;merchantId:string|null}
interface Plan { tripId:string;version:number;routeName:string;merchantName:string;vehicle:{id:string;name:string;plate:string};driver:Choice;startAt:string;endAt:string;mode:string;stops:{stationId:string;name:string;arrivalAt:string;departureAt:string}[] }
interface Board {role:string;plans:Plan[];resources?:Resource[];configs?:Config[];trips?:Trip[];routes?:Choice[];merchants?:Choice[];drivers?:Choice[]}
const emptyForm=()=>({name:'',plate:'',seats:'',start:'',end:'',reason:'',note:'',blockStart:'',blockEnd:'',blockReason:''});
function beijing(s:string) { return s?new Date(Date.parse(s)+28800000).toISOString().slice(0,16).replace('T',' '):''; }
function wire(s:string) { return s.trim().replace(' ','T')+':00+08:00'; }
const modes=['先销售后安排','售前确定承运商'];
interface Manifest {entries:{ticketId:string;nameMasked:string;ticketType:string;fromName:string;toName:string;departureAt:string}[];total:number;planVersion:number}
Page({
  data:{manifest:null as Manifest|null,manifestLoading:false,manifestError:'',loading:false,busy:false,error:'',needsLogin:false,role:'',plans:[] as Plan[],resources:[] as Resource[],configs:[] as Config[],trips:[] as Trip[],tripLabels:[] as string[],merchants:[] as Choice[],drivers:[] as Choice[],vehicles:[] as Resource[],registeredDrivers:[] as Resource[],
    tripIndex:0,vehicleIndex:0,driverIndex:0,merchantIndex:0,accountIndex:0,modeIndex:0,modes,resourceIndex:0,resourceLabels:['新增车辆','登记司机账号'],form:emptyForm(),detail:null as null|{plan:Plan;reports:unknown[];history:unknown[]},selectedTrip:'',editResource:null as Resource|null,reportIndex:0,reportKinds:['延误','车辆故障','其他异常']},
  epoch:0, actionKeys:{} as Record<string,string>,
  onShow(){void this.load();},
  onHide(){this.epoch++;this.actionKeys={};this.setData({role:'',plans:[],resources:[],configs:[],trips:[],merchants:[],drivers:[],vehicles:[],registeredDrivers:[],manifest:null,manifestError:'',manifestLoading:false,detail:null,selectedTrip:'',editResource:null,form:emptyForm(),busy:false,loading:false});},
  onUnload(){this.onHide();},
  login(){openLogin();},
  async load(){
    const epoch=++this.epoch,started=token();this.setData({loading:true,error:'',needsLogin:!started,detail:null,manifest:null,manifestError:'',manifestLoading:false});
    if(!started){this.setData({loading:false,role:'',plans:[],resources:[],trips:[],merchants:[],drivers:[]});return;}
    try{const b=await request<Board>('/dispatch');if(epoch!==this.epoch||started!==token())return;
      const resources=(b.resources||[]).map(r=>({...r,unavailable:r.unavailable.map(b=>({...b,startLabel:beijing(b.startAt),endLabel:beijing(b.endAt)}))})),trips=b.trips||[];
      this.setData({role:b.role,plans:b.plans.map(p=>({...p,startAt:beijing(p.startAt),endAt:beijing(p.endAt)})),resources,configs:b.configs||[],trips,tripLabels:trips.map(t=>`${(b.routes||[]).find(r=>r.id===t.routeId)?.name||t.routeId} · ${beijing(t.departureAt)} · ${t.capacity}座`),merchants:b.merchants||[],drivers:b.drivers||[],vehicles:resources.filter(r=>r.kind==='vehicles'),registeredDrivers:resources.filter(r=>r.kind==='drivers'),tripIndex:0,vehicleIndex:0,driverIndex:0,merchantIndex:0,accountIndex:0,editResource:null});
      this.selectTrip();
    }catch(e){if(epoch===this.epoch&&(started===token()||!token()))this.setData({error:message(e),needsLogin:!token(),role:'',plans:[],resources:[],trips:[],merchants:[],drivers:[]});}
    finally{if(epoch===this.epoch)this.setData({loading:false});}
  },
  field(e:WechatMiniprogram.Input){const k=String(e.currentTarget.dataset.key);if(Object.keys(emptyForm()).includes(k))this.setData({[`form.${k}`]:e.detail.value});},
  pick(e:WechatMiniprogram.PickerChange){const k=String(e.currentTarget.dataset.key);if(['tripIndex','vehicleIndex','driverIndex','merchantIndex','accountIndex','modeIndex','resourceIndex','reportIndex'].includes(k)){this.setData({[k]:Number(e.detail.value)});if(k==='tripIndex')this.selectTrip();if(k==='resourceIndex')this.setData({editResource:null});}},
  selectTrip(){const t=this.data.trips[this.data.tripIndex];if(!t)return;const c=this.data.configs.find(x=>x.tripId===t.id);this.setData({modeIndex:c?.mode==='PREASSIGNED'?1:0,merchantIndex:Math.max(0,this.data.merchants.findIndex(m=>m.id===c?.merchantId)), 'form.start':beijing(t.departureAt),'form.end':beijing(t.stopTimes?.[t.stopTimes.length-1]?.arrivalAt||''),'form.reason':''});},
  async act(path:string,data:Record<string,unknown>,idempotent=false){
    if(this.data.busy)return;const epoch=this.epoch,started=token();if(!started){this.setData({needsLogin:true});return;}
    const signature=started+path+JSON.stringify(data);
    if(idempotent){this.actionKeys[signature] ||= `dispatch_${Date.now()}_${Math.random().toString(36).slice(2)}`;data={...data,requestKey:this.actionKeys[signature]};}
    this.setData({busy:true,error:''});
    try{await request(path,'POST',data);if(epoch!==this.epoch||started!==token())return;delete this.actionKeys[signature];this.setData({busy:false});wx.showToast({title:'已保存',icon:'success'});await this.load();}
    catch(e){if(epoch===this.epoch&&(started===token()||!token()))this.setData({error:message(e),needsLogin:!token()});}
    finally{if(epoch===this.epoch)this.setData({busy:false});}
  },
  configure(){if(this.data.role!=='ADMIN')return;const t=this.data.trips[this.data.tripIndex];if(!t)return;const c=this.data.configs.find(x=>x.tripId===t.id);void this.act(`/dispatch/trips/${encodeURIComponent(t.id)}/config`,{version:c?.version||0,mode:this.data.modeIndex?'PREASSIGNED':'PLATFORM_LATER',merchantId:this.data.merchants[this.data.merchantIndex]?.id});},
  assign(){if(this.data.role!=='ADMIN')return;const t=this.data.trips[this.data.tripIndex],v=this.data.vehicles[this.data.vehicleIndex],d=this.data.registeredDrivers[this.data.driverIndex];if(!t||!v||!d){this.setData({error:'请先登记车辆和司机资源'});return;}const c=this.data.configs.find(x=>x.tripId===t.id),p=this.data.plans.find(x=>x.tripId===t.id);void this.act(`/dispatch/trips/${encodeURIComponent(t.id)}/plan`,{version:p?.version||0,tripVersion:t.version,configVersion:c?.version||0,vehicleId:v.id,vehicleVersion:v.version,driverId:d.id,driverVersion:d.version,startAt:wire(this.data.form.start),endAt:wire(this.data.form.end),reason:this.data.form.reason},true);},
  edit(e:WechatMiniprogram.BaseEvent){const r=this.data.resources.find(x=>x.id===e.currentTarget.dataset.id&&x.kind===e.currentTarget.dataset.kind);if(!r)return;this.setData({editResource:r,resourceIndex:r.kind==='drivers'?1:0,merchantIndex:Math.max(0,this.data.merchants.findIndex(m=>m.id===r.merchantId)),'form.name':r.name,'form.plate':r.plate||'','form.seats':String(r.seats||'')});},
  newResource(){this.setData({editResource:null,'form.name':'','form.plate':'','form.seats':''});},
  saveResource(){if(this.data.role!=='ADMIN')return;const r=this.data.editResource,kind=this.data.resourceIndex?'drivers':'vehicles';void this.act(`/dispatch/resources/${kind}${r?'/'+encodeURIComponent(r.id):''}`,{version:r?.version||0,merchantId:this.data.merchants[this.data.merchantIndex]?.id,enabled:r?.enabled??true,unavailable:(r?.unavailable||[]).map(b=>({...b,startAt:wire(beijing(b.startAt)),endAt:wire(beijing(b.endAt))})),driverId:this.data.drivers[this.data.accountIndex]?.id,name:this.data.form.name,plate:this.data.form.plate,seats:Number(this.data.form.seats)});},
  resourceChange(e:WechatMiniprogram.BaseEvent){const r=this.data.editResource;if(this.data.role!=='ADMIN'||!r)return;const change=String(e.currentTarget.dataset.change);let unavailable=r.unavailable.map(b=>({...b,startAt:wire(beijing(b.startAt)),endAt:wire(beijing(b.endAt))}));if(change==='add')unavailable.push({startAt:wire(this.data.form.blockStart),endAt:wire(this.data.form.blockEnd),reason:this.data.form.blockReason});if(change==='remove')unavailable=unavailable.filter((_,i)=>i!==Number(e.currentTarget.dataset.index));void this.act(`/dispatch/resources/${r.kind}/${encodeURIComponent(r.id)}`,{...r,enabled:change==='toggle'?!r.enabled:r.enabled,unavailable});},
  async open(e:WechatMiniprogram.BaseEvent){if(this.data.busy)return;const id=String(e.currentTarget.dataset.id),epoch=++this.epoch,started=token();this.setData({manifest:null,manifestError:'',manifestLoading:false,detail:null,selectedTrip:id,error:'',loading:true});try{const result=await request<{plan:Plan;reports:unknown[];history:unknown[]}>(`/dispatch/trips/${encodeURIComponent(id)}`);if(epoch!==this.epoch||started!==token())return;result.plan={...result.plan,startAt:beijing(result.plan.startAt),endAt:beijing(result.plan.endAt),stops:result.plan.stops.map(s=>({...s,arrivalAt:beijing(s.arrivalAt),departureAt:beijing(s.departureAt)}))};this.setData({detail:result});}catch(e){if(epoch===this.epoch&&(started===token()||!token()))this.setData({error:message(e),needsLogin:!token()});}finally{if(epoch===this.epoch)this.setData({loading:false});}},
  async manifest(){
    if(!this.data.detail||this.data.manifestLoading)return;
    const epoch=this.epoch,started=token(),id=this.data.selectedTrip;
    this.setData({manifest:null,manifestLoading:true,manifestError:''});
    try{const result=await request<Manifest>(`/dispatch/trips/${encodeURIComponent(id)}/manifest`);
      if(epoch!==this.epoch||started!==token()||id!==this.data.selectedTrip)return;
      if(result.planVersion!==this.data.detail?.plan.version){this.setData({manifestError:'安排已更新，请重新打开任务再查看名单。'});return;}
      this.setData({manifest:{...result,entries:result.entries.map(e=>({...e,departureAt:beijing(e.departureAt)}))}});
    }catch(e){if(epoch===this.epoch&&(started===token()||!token()))this.setData({manifestError:message(e),needsLogin:!token()});}
    finally{if(epoch===this.epoch)this.setData({manifestLoading:false});}
  },
  report(){if(this.data.role!=='DRIVER'||!this.data.detail)return;void this.act(`/dispatch/trips/${encodeURIComponent(this.data.selectedTrip)}/reports`,{planVersion:this.data.detail.plan.version,kind:['DELAY','BREAKDOWN','OTHER'][this.data.reportIndex],note:this.data.form.note},true);},
});


