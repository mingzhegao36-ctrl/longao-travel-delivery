import { currentLocation, hasCoordinates, navigateStation, stationDistances } from '../../utils/location';
import { request, message, token, localPreview } from '../../utils/session';
import { type PublicRoute, type RouteList } from '../../utils/catalog';
import { intervalChoices, intervalOpen, type StationChoice } from '../../utils/bus-query';

Page({
  _routeId: '',
  _epoch: 0,
  _navigating: false,
  _locationAttempted: false,
  _preferences: { fromId: '', toId: '', date: '' },
  data: {
    local: localPreview(),
    locationBusy: false,
    distances: {} as ReturnType<typeof stationDistances>,
    loading: true,
    error: '',
    stationSheet: '' as '' | 'fromIndex' | 'toIndex',
    route: null as PublicRoute | null,
    fromIndex: 0,
    toIndex: 1,
    fromChoices: [] as StationChoice[],
    toChoices: [] as StationChoice[],
    fromChoiceIndex: 0,
    toChoiceIndex: 0,
  },
  onLoad(options: Record<string, string | undefined>) {
    this._routeId = options.id || '';
    this._preferences = {
      fromId: options.fromId || '',
      toId: options.toId || '',
      date: options.date || '',
    };
  },
  onShow() {
    this._navigating = false;
    this._locationAttempted = false;
    void this.load();
  },
  onHide() {
    this.closeStationSheet();
    this._epoch++;
    this.setData({ distances: {}, locationBusy: false });
  },
  onUnload() {
    this.onHide();
  },
  async load() {
    const epoch = ++this._epoch;
    const startedToken = token();
    const previous = this.data.route;
    if (previous) {
      this._preferences.fromId = previous.stations[this.data.fromIndex]?.id || '';
      this._preferences.toId = previous.stations[this.data.toIndex]?.id || '';
    }
    this.setData({ loading: true, error: '', route: null, stationSheet: '', distances: {} });
    try {
      const result = await request<RouteList>('/catalog/routes');
      if (epoch !== this._epoch || startedToken !== token()) return;
      const route = result.routes.find(item => item.id === this._routeId);
      if (!route) throw new Error('线路已停用，请返回重选');
      const choices = intervalChoices(route, this._preferences.fromId, this._preferences.toId);
      if (!choices) throw new Error('暂无开放售票区间，请返回重选');
      this.setData({ route, ...choices });
      if (!this._locationAttempted) {
        this._locationAttempted = true;
        void this.findNearest(true);
      }
    } catch (error) {
      if (epoch === this._epoch && startedToken === token()) this.setData({ error: message(error) });
    } finally {
      if (epoch === this._epoch && startedToken === token()) this.setData({ loading: false });
    }
  },
  openStationSheet(event: WechatMiniprogram.BaseEvent) {
    const field = event.currentTarget.dataset.field;
    if (!this.data.route || this.data.loading) return;
    if (field === 'fromIndex' || field === 'toIndex') this.setData({ stationSheet: field });
  },
  closeStationSheet() {
    this.setData({ stationSheet: '' });
  },
  stopSheetTouch() {
    // The backdrop consumes touch movement while the list scrolls independently.
  },
  chooseStation(event: WechatMiniprogram.BaseEvent) {
    this.selectChoice(this.data.stationSheet, Number(event.currentTarget.dataset.index));
    this.closeStationSheet();
  },
  pick(event: WechatMiniprogram.PickerChange) {
    this.selectChoice(event.currentTarget.dataset.field, Number(event.detail.value));
  },
  selectChoice(field: unknown, index: number) {
    const { route, fromIndex, toIndex } = this.data;
    if (!route || this.data.loading || !Number.isSafeInteger(index)) return;
    if (field !== 'fromIndex' && field !== 'toIndex') return;
    const choice = (field === 'fromIndex' ? this.data.fromChoices : this.data.toChoices)[index];
    if (!choice) return;
    const from = field === 'fromIndex' ? choice.id : route.stations[fromIndex].id;
    const to = field === 'toIndex' ? choice.id : route.stations[toIndex].id;
    const choices = intervalChoices(route, from, to);
    if (choices) this.setData({ ...choices });
  },
  search() {
    const { route, fromIndex, toIndex } = this.data;
    if (!route || this.data.loading || this._navigating || !intervalOpen(route, fromIndex, toIndex)) return;
    this._navigating = true;
    const query = 'id=' + encodeURIComponent(route.id)
      + '&fromId=' + encodeURIComponent(route.stations[fromIndex].id)
      + '&toId=' + encodeURIComponent(route.stations[toIndex].id)
      + '&date=' + encodeURIComponent(this._preferences.date);
    wx.navigateTo({
      url: '/pages/bus-calendar/index?mode=query&' + query,
      events: {
        dateSelected: (value: { date?: string }) => {
          if (/^\d{4}-\d{2}-\d{2}$/.test(value.date || '')) this._preferences.date = value.date || '';
        },
      },
      fail: () => { wx.showToast({ title: '打开失败，请重试', icon: 'none' }); },
      complete: () => { this._navigating = false; },
    });
  },
  guidance(event: WechatMiniprogram.BaseEvent) {
    const station = this.data.route?.stations.find(item => item.id === event.currentTarget.dataset.id);
    if (!station || this._navigating) return;
    this._navigating = true;
    wx.navigateTo({
      url: '/pages/bus-station-guide/index?id=' + encodeURIComponent(this._routeId)
        + '&stationId=' + encodeURIComponent(station.id),
      complete: () => { this._navigating = false; },
    });
  },
  locate() { void this.findNearest(false); },
  async findNearest(automatic: boolean) {
    const route = this.data.route;
    if (!route || this.data.locationBusy || !route.stations.some(hasCoordinates)) return;
    const epoch = this._epoch, session = token();
    this.setData({ locationBusy: true });
    const point = await currentLocation(automatic);
    if (epoch !== this._epoch || session !== token()) return;
    this.setData({ distances: stationDistances(route.stations, point), locationBusy: false });
  },
  navigate(event: WechatMiniprogram.BaseEvent) {
    const station = this.data.route?.stations.find(item => item.id === event.currentTarget.dataset.id);
    if (!station) return;
    if (hasCoordinates(station)) { void navigateStation(station); return; }
    wx.showModal({
      title: '站点位置待完善',
      content: station.address || '暂未提供站点地址，请联系客服确认。',
      showCancel: false,
    });
  },
});
