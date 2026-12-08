import { request, message, localPreview, token } from '../../utils/session';
import { chinaDate, price, bookingNotice, canBookRoute, type PublicRoute, type RouteList } from '../../utils/catalog';
import { bookingUrl, chinaTime } from '../../utils/bus-orders';
import { servesInterval, intervalChoices, intervalOpen, dateChoices, tripPresentation,
  type QueryTrip, type DateChoice, type StationChoice } from '../../utils/bus-query';
Page({
  _routeId: '',
  _allRoutes: false,
  _directory: [] as PublicRoute[],
  _epoch: 0,
  _navigating: false,
  _calendarDate: '',
  _preferences: { fromId: '', toId: '', date: '' },
  data: {
    bookingEnabled: false,
    paymentNotice: '',
    dateScrollId: '',
    loading: true,
    querying: false,
    error: '',
    queryError: '',
    route: null as PublicRoute | null,
    fromIndex: 0,
    toIndex: 1,
    fromChoices: [] as StationChoice[],
    toChoices: [] as StationChoice[],
    fromChoiceIndex: 0,
    toChoiceIndex: 0,
    date: '',
    today: chinaDate(),
    endDate: chinaDate(),
    dateChoices: [] as DateChoice[],
    datesExpanded: false,
    searched: false,
    trips: [] as (QueryTrip & { time: string; arrival: string; cutoff: string; fare: string })[],
  },
  onLoad(options: Record<string, string | undefined>) {
    this._routeId = options.id || '';
    this._allRoutes = options.allRoutes === '1';
    this._preferences = {
      fromId: options.fromId || '',
      toId: options.toId || '',
      date: options.date || '',
    };
  },
  onShow() { void this.load(); },
  onHide() {
    this._epoch++;
    this.setData({ querying: false });
  },
  onUnload() {
    this._epoch++;
    this.getOpenerEventChannel?.().emit?.('dateSelected', { date: this.data.date });
  },
  async load() {
    const epoch = ++this._epoch;
    const startedToken = token();
    this._navigating = false;
    const previousRoute = this.data.route;
    if (previousRoute) {
      this._preferences = {
        fromId: previousRoute.stations[this.data.fromIndex]?.id || '',
        toId: previousRoute.stations[this.data.toIndex]?.id || '',
        date: this._calendarDate || this.data.date,
      };
    }
    this._calendarDate = '';
    const { fromId: previousFrom, toId: previousTo, date: previousDate } = this._preferences;
    this.setData({
      loading: true, querying: false, error: '', queryError: '', route: null,
      bookingEnabled: false, datesExpanded: false, searched: false, trips: [],
      fromChoices: [], toChoices: [],
    });
    try {
      const result = await request<RouteList>('/catalog/routes');
      if (epoch !== this._epoch || startedToken !== token()) return;
      this._directory = result.routes;
      const route = result.routes.find(r => r.id === this._routeId)
        ?? (this._allRoutes ? result.routes.find(r => servesInterval(r, previousFrom, previousTo)) : undefined);
      if (!route || route.stations.length < 2) throw new Error('线路已停用或站点不可用，请返回选择其他线路');
      const stations = intervalChoices(route, previousFrom, previousTo);
      if (!stations) throw new Error('当前线路暂无开放售票区间，请返回选择其他线路');
      // Older directory responses omitted endDate and used a 21-day window.
      const endDate = result.endDate || new Date(Date.parse(result.today + 'T00:00:00Z') + 20 * 86400000)
        .toISOString().slice(0, 10);
      const choices = dateChoices(result.today, endDate);
      if (!choices.length) throw new Error('可查询日期暂不可用，请重新加载');
      const preferredDate = previousDate || route.nextDate;
      const date = choices.some(choice => choice.value === preferredDate) ? preferredDate : choices[0].value;
      this.setData({
        bookingEnabled: canBookRoute(localPreview(), result.dataMode, result.bookingEnabled, route),
        route,
        ...stations,
        date,
        today: result.today,
        endDate,
        dateChoices: choices,
        dateScrollId: `day-${date}`,
      });
    } catch (error) { if (epoch === this._epoch && startedToken === token()) this.setData({ error: message(error) }); }
    finally { if (epoch === this._epoch && startedToken === token()) this.setData({ loading: false }); }
    if (epoch === this._epoch && startedToken === token() && this.data.route) await this.search();
  },
  openCalendar() {
    const { route, fromIndex, toIndex, date } = this.data;
    if (!route || this._navigating || this.data.loading) return;
    this._navigating = true;
    const fromId = route.stations[fromIndex].id;
    const toId = route.stations[toIndex].id;
    const query = `id=${encodeURIComponent(route.id)}&fromId=${encodeURIComponent(fromId)}`
      + `&toId=${encodeURIComponent(toId)}&date=${encodeURIComponent(date)}`;
    wx.navigateTo({
      url: '/pages/bus-calendar/index?' + query + (this._allRoutes ? '&allRoutes=1' : ''),
      events: {
        dateConfirmed: (value: { date?: string; routeId?: string; fromId?: string; toId?: string }) => {
          if (value.routeId === route.id && value.fromId === fromId && value.toId === toId
            && this.data.dateChoices.some(day => day.value === value.date)) {
            this._calendarDate = value.date || '';
          }
        },
      },
      fail: () => {
        wx.showToast({ title: '日历打开失败，请重试', icon: 'none' });
      },
      complete: () => { this._navigating = false; },
    });
  },
  toggleDates() {
    this.openCalendar();
  },
  async changeDate(event: WechatMiniprogram.BaseEvent) {
    this.selectDate(event);
    await this.search();
  },
  selectDate(event: WechatMiniprogram.BaseEvent) {
    const date = String(event.currentTarget.dataset.date);
    if (!this.data.dateChoices.some(choice => choice.value === date)) return;
    if (date === this.data.date) {
      this.setData({ datesExpanded: false });
      return;
    }
    this._epoch++;
    this.setData({
      date,
      datesExpanded: false,
      searched: false,
      querying: false,
      queryError: '',
      trips: [],
    });
  },
  pick(event: WechatMiniprogram.PickerChange) {
    const field = String(event.currentTarget.dataset.field);
    if (field !== 'fromIndex' && field !== 'toIndex') return;
    const index = Number(event.detail.value);
    const route = this.data.route;
    if (!route || this.data.loading || !Number.isSafeInteger(index)) return;
    const choice = (field === 'fromIndex' ? this.data.fromChoices : this.data.toChoices)[index];
    if (!choice) return;
    const fromId = field === 'fromIndex' ? choice.id : route.stations[this.data.fromIndex]?.id;
    const toId = field === 'toIndex' ? choice.id : route.stations[this.data.toIndex]?.id;
    const stations = intervalChoices(route, fromId || '', toId || '');
    if (!stations) return;
    this._epoch++;
    this.setData({
      ...stations,
      searched: false,
      querying: false,
      queryError: '',
      trips: [],
    });
  },
  async search() {
    const { route, fromIndex, toIndex, date } = this.data;
    if (!route || this.data.loading || this.data.querying) return;
    if (!route.stations[fromIndex] || !route.stations[toIndex]) {
      this.setData({ queryError: '站点已变化，请重新加载线路', searched: false, trips: [] });
      return;
    }
    if (!intervalOpen(route, fromIndex, toIndex)) {
      this.setData({ queryError: '上车站至下车站的区间尚未开放售票，请重新选择', searched: false, trips: [] });
      return;
    }
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({ querying: true, queryError: '', searched: false, trips: [] });
    try {
      const query = `date=${encodeURIComponent(date)}&from=${encodeURIComponent(route.stations[fromIndex].id)}&to=${encodeURIComponent(route.stations[toIndex].id)}`;
      const result = await request<{
        trips: QueryTrip[]; route: PublicRoute; bookingEnabled?: boolean; paymentEnabled?: boolean; dataMode?: string;
      }>(`/catalog/routes/${encodeURIComponent(route.id)}/trips?${query}`);
      if (epoch !== this._epoch || startedToken !== token()) return;
      const nextFrom = result.route.stations.findIndex(s => s.id === route.stations[fromIndex].id);
      const nextTo = result.route.stations.findIndex(s => s.id === route.stations[toIndex].id);
      if (result.route.id !== route.id) throw new Error('线路已变化，请重新加载线路');
      const stations = intervalChoices(result.route,
        route.stations[fromIndex].id, route.stations[toIndex].id);
      if (!stations) {
        this.setData({ route: null, fromChoices: [], toChoices: [], error: '当前线路暂无开放售票区间' });
        return;
      }
      if (!intervalOpen(result.route, nextFrom, nextTo)) {
        this.setData({
          route: result.route,
          ...stations,
          queryError: '售票区间已调整，请核对站点后重新查询',
        });
        return;
      }
      let bookingEnabled = canBookRoute(localPreview(), result.dataMode, result.bookingEnabled, result.route);
      const trips = result.trips.map(t => ({ ...t, routeName: result.route.name, bookingEnabled: bookingEnabled && t.bookingEnabled !== false }));
      if (this._allRoutes) {
        const from = route.stations[fromIndex].id;
        const to = route.stations[toIndex].id;
        for (const other of this._directory.filter(r => r.id !== route.id && servesInterval(r, from, to))) {
          const extra = await request<typeof result>(`/catalog/routes/${encodeURIComponent(other.id)}/trips?${query}`);
          if (epoch !== this._epoch || startedToken !== token()) return;
          if (extra.route.id !== other.id || !servesInterval(extra.route, from, to)) continue;
          const enabled = canBookRoute(localPreview(), extra.dataMode, extra.bookingEnabled, extra.route);
          bookingEnabled ||= enabled;
          trips.push(...extra.trips.map(t => ({ ...t, routeName: extra.route.name, bookingEnabled: enabled && t.bookingEnabled !== false })));
        }
        trips.sort((a, b) => Date.parse(a.departureAt) - Date.parse(b.departureAt));
      }
      this.setData({
        bookingEnabled,
        paymentNotice: bookingNotice(result.dataMode, bookingEnabled, result.paymentEnabled),
        route: result.route,
        ...stations,
        trips: trips.map(t => ({
          ...t,
          ...tripPresentation(t),
          routeName: this._allRoutes ? t.routeName : '',
          time: chinaTime(t.departureAt).slice(11, 16),
          arrival: t.arrivalAt && Number.isFinite(Date.parse(t.arrivalAt)) ? chinaTime(t.arrivalAt) : '待定',
          cutoff: t.cutoffAt.slice(5, 10) + ' ' + t.cutoffAt.slice(11, 16),
          fare: price(t.fareFen),
        })),
        searched: true,
      });
    } catch (error) { if (epoch === this._epoch && startedToken === token()) this.setData({ queryError: message(error) }); }
    finally { if (epoch === this._epoch && startedToken === token()) this.setData({ querying: false }); }
  },
  choose(event: WechatMiniprogram.BaseEvent) {
    const { route, fromIndex, toIndex, searched, querying } = this.data;
    const trip = this.data.trips.find(t => t.id === event.currentTarget.dataset.id);
    if (!route?.stations[fromIndex] || !route.stations[toIndex] || !intervalOpen(route, fromIndex, toIndex)) return;
    if (!this.data.bookingEnabled || !route || !trip || trip.salesPaused || trip.bookingEnabled === false || !Number.isSafeInteger(trip.remaining) || trip.remaining === null || trip.remaining <= 0 || !searched || querying) return;
    if (this._navigating) return;
    this._navigating = true;
    wx.navigateTo({
      url: bookingUrl({ tripId: trip.id, fromId: route.stations[fromIndex].id, toId: route.stations[toIndex].id }),
      fail: () => { wx.showToast({ title: '打开失败，请重试', icon: 'none' }); },
      complete: () => { this._navigating = false; },
    });
  },
});
