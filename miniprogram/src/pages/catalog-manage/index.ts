import { ApiError, request, message, openLogin, token } from '../../utils/session';
import { chinaDate, price, type Catalog, type Station, type Route, type Trip, type TripImpact } from '../../utils/catalog';
type Kind = 'stations' | 'routes' | 'trips';
function blank() {
  return { id: '', version: 0, name: '', address: '', guidance: '', stationIds: [] as string[], prices: [] as {fromId:string;toId:string;label:string;value:string}[], times: [] as {stationId:string;name:string;arrivalAt:string;departureAt:string}[], routeId: '', departureDate: chinaDate(1), departureTime: '08:00', cutoffDate: chinaDate(1), cutoffTime: '07:30', fare: '', capacity: '', enabled: false };
}
interface Row { id: string; title: string; summary: string; detail: string; enabled: boolean; warning: string }
Page({
  _epoch: 0,
  _impactEpoch:0,
  data: { adjustingStops: false, impact:null as TripImpact|null,impactLoading:false,impactError:'',dataMode: '', loading: true, saving: false, authorized: false, needsLogin: false, error: '', formError: '', tab: 'stations' as Kind, tabName: '站点', editing: false, form: blank(), stations: [] as Station[], routes: [] as Route[], trips: [] as Trip[], rows: [] as Row[], selectedStops: [] as Station[], routeIndex: -1, stationIndex: 0 },
  onShow() { void this.load(); },
  onHide() { this.clearImpact(); },
  onUnload() { this._epoch++; this.clearImpact(); },
  clearImpact() { this._impactEpoch++;this.setData({impact:null,impactLoading:false,impactError:''}); },
  async showImpact(event:WechatMiniprogram.BaseEvent) {
    if(!this.data.authorized||this.data.saving||this.data.editing||this.data.tab!=='trips')return;
    const trip=this.data.trips.find(t=>t.id===String(event.currentTarget.dataset.id||'')),startedToken=token();
    this.clearImpact();if(!trip||!startedToken)return;
    const epoch=this._impactEpoch;this.setData({impactLoading:true});
    try {
      const impact=await request<TripImpact>(`/catalog/admin/trips/${encodeURIComponent(trip.id)}/impact?version=${trip.version}`);
      if(epoch!==this._impactEpoch||token()!==startedToken)return;
      this.setData({impact});wx.pageScrollTo({scrollTop:0,duration:150});
    } catch(error) {if(epoch===this._impactEpoch&&token()===startedToken)this.setData({impactError:message(error)});}
    finally {if(epoch===this._impactEpoch)this.setData({impactLoading:false});}
  },
  async load() {
    if (this.data.saving) return;
    this.clearImpact();
    const epoch = ++this._epoch, startedToken = token();
    this.setData({ loading: true, authorized: false, error: '', needsLogin: !startedToken, editing: false, rows: [], stations: [], routes: [], trips: [] });
    if (!startedToken) { this.setData({ loading: false }); return; }
    try {
      const result = await request<Catalog>('/catalog/admin');
      if (epoch !== this._epoch || token() !== startedToken) return;
      this.setData({ ...result, authorized: true }); this.renderRows();
      wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    } catch (error) { if (epoch === this._epoch) this.setData({ error: message(error), needsLogin: error instanceof ApiError && error.status === 401 }); }
    finally { if (epoch === this._epoch) this.setData({ loading: false }); }
  },
  login() { openLogin(); },
  adjust(event:WechatMiniprogram.BaseEvent) {const id=String(event.currentTarget.dataset.id||'');if(this.data.authorized&&!this.data.saving&&this.data.trips.some(t=>t.id===id))wx.navigateTo({url:'/pages/trip-adjustment/index?id='+encodeURIComponent(id)});},
  renderRows() {
    const { tab, stations, routes, trips } = this.data;
    const rows: Row[] = tab === 'stations' ? stations.map(s => ({ id: s.id, title: s.name, summary: s.address, detail: s.guidance, enabled: s.enabled, warning: !s.enabled && routes.some(r => r.stationIds.indexOf(s.id) >= 0) ? '停用后，关联线路及班次不对用户展示' : '' }))
      : tab === 'routes' ? routes.map(r => ({ id: r.id, title: r.name, summary: r.stationIds.map(id => stations.find(s => s.id === id)?.name || '站点不存在').join(' → '), detail: `${r.stationIds.length} 个站点 · 单向线路`, enabled: r.enabled, warning: r.enabled && !r.available ? '有停用站点，用户暂不可查询' : '' }))
      : trips.slice().sort((a, b) => b.departureAt.localeCompare(a.departureAt)).map(t => ({ id: t.id, title: routes.find(r => r.id === t.routeId)?.name || '线路不存在', summary: `${t.departureAt.slice(0, 10)} ${t.departureAt.slice(11, 16)} 发车`, detail: !t.segments ? `计划容量 ${t.capacity} 人；库存尚未接入` : `每段容量 ${t.capacity} 人；${(t.segments || []).map(s => `${stations.find(p => p.id === s.fromId)?.name || s.fromId} → ${stations.find(p => p.id === s.toId)?.name || s.toId}：占 ${s.occupied} / 余 ${s.remaining}`).join("；")}`, enabled: t.enabled, warning: !routes.find(r => r.id === t.routeId)?.available ? '所属线路不可查询' : !t.stopTimes ? '请补齐逐站时刻和线路区间价' : '按上车站时刻停售' }));
    this.setData({ rows });
  },
  toggleStops() {
    if (!this.data.saving) this.setData({ adjustingStops: !this.data.adjustingStops });
  },
  selectTab(event: WechatMiniprogram.BaseEvent) {
    if (this.data.saving || this.data.editing) { wx.showToast({ title: '请先保存或取消当前编辑', icon: 'none' }); return; }
    const tab = String(event.currentTarget.dataset.tab) as Kind;
    if (!['stations', 'routes', 'trips'].includes(tab)) return;
    this.clearImpact();
    this.setData({ tab, tabName: { stations: '站点', routes: '线路', trips: '班次' }[tab], formError: '' }); this.renderRows();
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },
  edit(event: WechatMiniprogram.BaseEvent) {
    if (this.data.saving || !this.data.authorized) return;
    this.clearImpact();
    const id = String(event.currentTarget.dataset.id || ''), form = blank();
    const { tab } = this.data;
    if (id) {
      if (tab === 'stations') { const item = this.data.stations.find(s => s.id === id); if (!item) return; Object.assign(form, item); }
      if (tab === 'routes') { const item = this.data.routes.find(r => r.id === id); if (!item) return; Object.assign(form, item, { stationIds: [...item.stationIds] }); }
      if (tab === 'trips') { const item = this.data.trips.find(t => t.id === id); if (!item) return; Object.assign(form, item, { departureDate: item.departureAt.slice(0, 10), departureTime: item.departureAt.slice(11, 16), cutoffDate: item.cutoffAt.slice(0, 10), cutoffTime: item.cutoffAt.slice(11, 16), fare: price(item.fareFen), capacity: String(item.capacity) }); }
    }
    this.setData({ form, adjustingStops: false, editing: true, formError: '', routeIndex: this.data.routes.findIndex(r => r.id === form.routeId), stationIndex: 0 }); this.renderStops(); this.configureRows();
    wx.pageScrollTo({ scrollTop: 0, duration: 150 });
  },
  cancel() { if (!this.data.saving) { this.setData({ editing: false, formError: '', form: blank() }); wx.pageScrollTo({ scrollTop: 0, duration: 0 }); } },
  field(event: WechatMiniprogram.Input | WechatMiniprogram.PickerChange) {
    if (this.data.saving) return;
    const field = String(event.currentTarget.dataset.field);
    if (['name', 'address', 'guidance', 'departureDate', 'departureTime', 'cutoffDate', 'cutoffTime', 'fare', 'capacity'].includes(field)) this.setData({ [`form.${field}`]: String(event.detail.value) });
  },
  enabled(event: WechatMiniprogram.SwitchChange) { if (!this.data.saving) this.setData({ 'form.enabled': event.detail.value }); },
  pickRoute(event: WechatMiniprogram.PickerChange) {
    if (this.data.saving) return;
    const index = Number(event.detail.value), route = this.data.routes[index];
    if (route) { this.setData({ routeIndex: index, 'form.routeId': route.id, 'form.times': [] }); this.configureRows(); }
  },
  addStop(event: WechatMiniprogram.PickerChange) {
    if (this.data.saving) return;
    const index = Number(event.detail.value), station = this.data.stations[index];
    if (!station) return;
    if (this.data.form.stationIds.includes(station.id)) { wx.showToast({ title: '站点已在线路中', icon: 'none' }); return; }
    this.setData({ stationIndex: index, 'form.stationIds': [...this.data.form.stationIds, station.id] }); this.renderStops(); this.configureRows();
  },
  moveStop(event: WechatMiniprogram.BaseEvent) {
    if (this.data.saving) return;
    const index = Number(event.currentTarget.dataset.index), action = String(event.currentTarget.dataset.action), ids = [...this.data.form.stationIds];
    if (action === 'remove') ids.splice(index, 1);
    else { const next = index + (action === 'up' ? -1 : 1); if (next < 0 || next >= ids.length) return; [ids[index], ids[next]] = [ids[next], ids[index]]; }
    this.setData({ 'form.stationIds': ids }); this.renderStops(); this.configureRows();
  },
  renderStops() { this.setData({ selectedStops: this.data.form.stationIds.map(id => this.data.stations.find(s => s.id === id)!).filter(Boolean) }); },
  configureRows() {
    const f=this.data.form, route=this.data.routes.find(r=>r.id===(this.data.tab==='routes'?f.id:f.routeId));
    if(this.data.tab==='routes')this.setData({'form.prices':([] as typeof f.prices).concat(...f.stationIds.map((fromId,i)=>f.stationIds.slice(i+1).map(toId=>({fromId,toId,label:(this.data.stations.find(s=>s.id===fromId)?.name||'')+' → '+(this.data.stations.find(s=>s.id===toId)?.name||''),value:f.prices.find(p=>p.fromId===fromId&&p.toId===toId)?.value ?? (route?.intervalFares?.find(p=>p.fromId===fromId&&p.toId===toId) ? price(route.intervalFares.find(p=>p.fromId===fromId&&p.toId===toId)!.fareFen) : '')}))))});
    if(this.data.tab==='trips'&&route) {
      const existing=this.data.trips.find(t=>t.id===f.id)?.stopTimes;
      this.setData({'form.times':route.stationIds.map(stationId=>({stationId,name:this.data.stations.find(s=>s.id===stationId)?.name||'',arrivalAt:existing?.find(s=>s.stationId===stationId)?.arrivalAt.slice(0,16)||'',departureAt:existing?.find(s=>s.stationId===stationId)?.departureAt.slice(0,16)||''}))});
    }
  },
  configField(event: WechatMiniprogram.Input) {
    if(this.data.saving)return;
    const {kind,index,key}=event.currentTarget.dataset;
    if ((kind==='prices'&&key==='value')||(kind==='times'&&(key==='arrivalAt'||key==='departureAt'))) this.setData({['form.'+kind+'['+Number(index)+'].'+key]:event.detail.value});
  },
  async save() {
    if (this.data.saving || !this.data.authorized) return;
    const { tab, form } = this.data;
    let payload: Record<string, unknown> = { enabled: form.enabled, version: form.version };
    if (tab === 'stations') Object.assign(payload, { name: form.name, address: form.address, guidance: form.guidance });
    if (tab === 'routes') {
      if(form.prices.some(p=>p.value && (!/^\d+(\.\d{1,2})?$/.test(p.value) || Number(p.value) <= 0))){this.setData({formError:'开放区间票价须大于零，暂不售票请留空'});return;}
      Object.assign(payload,{name:form.name,stationIds:form.stationIds,intervalFares:form.prices.filter(p=>p.value!=='').map(p=>({fromId:p.fromId,toId:p.toId,fareFen:Math.round(Number(p.value)*100)}))});
    }
    if (tab === 'trips') {
      if (!/^\d+$/.test(form.capacity) || form.times.length < 2) { this.setData({ formError: '请先选择线路，填写逐站时刻及正整数计划容量' }); return; }
      Object.assign(payload, { stopTimes:form.times.map(t=>({stationId:t.stationId,arrivalAt:t.arrivalAt+':00+08:00',departureAt:t.departureAt+':00+08:00'})), routeId: form.routeId, departureAt: `${form.departureDate}T${form.departureTime}:00+08:00`, cutoffAt: `${form.cutoffDate}T${form.cutoffTime}:00+08:00`, fareFen: 0, capacity: Number(form.capacity) });
    }
    this.setData({ saving: true, formError: '' });
    let saved = false;
    const startedToken = token();
    try {
      await request(`/catalog/admin/${tab}${form.id ? '/' + encodeURIComponent(form.id) : ''}`, 'POST', payload);
      if (token() !== startedToken) return;
      saved = true;
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch (error) { this.setData({ formError: message(error) }); }
    finally { this.setData({ saving: false }); }
    if (saved) await this.load();
  },
  preview() { wx.navigateTo({ url: '/pages/bus/index' }); },
});
