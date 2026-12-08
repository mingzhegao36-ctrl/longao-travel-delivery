import { request, token, message } from '../../utils/session';
import { price, type PublicRoute, type RouteList } from '../../utils/catalog';
import { dateChoices, intervalOpen, servesInterval, type QueryTrip } from '../../utils/bus-query';
import { calendarCells, type CalendarCell } from '../../utils/bus-calendar';

function dayFareLabel(trips: QueryTrip[]): string {
  if (!trips.length) return '无班次';
  if (trips.every(trip => trip.salesPaused)) return '暂停新售';
  const open = trips.filter(trip => !trip.salesPaused && trip.bookingEnabled !== false);
  if (!open.length) return trips.some(trip => trip.salesPaused) ? '暂无可售' : '暂未开售';
  if (open.every(trip => trip.remaining === 0)) {
    return open.length === trips.length ? '已售罄' : '暂无可售';
  }
  const fares = open.filter(trip => Number.isSafeInteger(trip.remaining) && (trip.remaining ?? 0) > 0)
    .map(trip => trip.fareFen).filter(fare => Number.isSafeInteger(fare) && fare >= 0);
  return fares.length ? '¥' + price(Math.min(...fares)) + (new Set(fares).size > 1 ? '起' : '') : '待查询';
}

function lastBrowseMonth(today: string, endDate: string): string {
  const [year, month] = today.split('-').map(Number);
  const nextYear = new Date(Date.UTC(year + 1, month - 1, 1)).toISOString().slice(0, 7);
  return endDate.slice(0, 7) > nextYear ? endDate.slice(0, 7) : nextYear;
}

Page({
  _epoch: 0,
  _routeId: '',
  _allRoutes: false,
  _routeIds: [] as string[],
  _fromId: '',
  _toId: '',
  _initialDate: '',
  _confirming: false,
  data: {
    choosingDate: false,
    loading: true,
    pricesLoading: false,
    error: '',
    today: '',
    endDate: '',
    selected: '',
    month: '',
    monthLabel: '',
    previousEnabled: false,
    nextEnabled: false,
    cells: [] as CalendarCell[],
    prices: {} as Record<string, string>,
    weekdays: ['日', '一', '二', '三', '四', '五', '六'],
  },
  onLoad(options: Record<string, string | undefined>) {
    this._routeId = options.id || '';
    this._allRoutes = options.allRoutes === '1';
    this._fromId = options.fromId || '';
    this._toId = options.toId || '';
    this._initialDate = options.date || '';
    this.setData({ choosingDate: options.mode === 'query' });
  },
  onShow() {
    void this.load();
  },
  onHide() {
    this._epoch++;
    this.setData({ pricesLoading: false });
  },
  onUnload() {
    this._epoch++;
  },
  render() {
    const { month, today, endDate, prices } = this.data;
    const cells = calendarCells(month, today, endDate, prices);
    let selected = this.data.selected;
    if (!selected || prices[selected] === '无班次') {
      selected = cells.find(cell => cell.enabled)?.value || '';
    }
    this.setData({
      monthLabel: month.replace('-', ' / '),
      cells,
      selected,
      previousEnabled: month > today.slice(0, 7),
      nextEnabled: month < lastBrowseMonth(today, endDate),
    });
  },
  async load() {
    const epoch = ++this._epoch;
    const startedToken = token();
    this._confirming = false;
    this.setData({ loading: true, pricesLoading: false, error: '', prices: {}, cells: [] });
    try {
      const result = await request<RouteList>('/catalog/routes');
      if (epoch !== this._epoch || startedToken !== token()) return;
      const route = result.routes.find(item => item.id === this._routeId);
      const from = route?.stations.findIndex(item => item.id === this._fromId) ?? -1;
      const to = route?.stations.findIndex(item => item.id === this._toId) ?? -1;
      if (!route || !intervalOpen(route, from, to)) throw new Error('售票区间已调整，请返回重选');
      this._routeIds = this._allRoutes ? result.routes.filter(r => servesInterval(r, this._fromId, this._toId)).map(r => r.id) : [route.id];
      const dates = dateChoices(result.today, result.endDate || result.today);
      if (!dates.length) throw new Error('日期暂不可用，请重试');
      const preferred = this.data.selected || this._initialDate;
      const selected = dates.some(day => day.value === preferred) ? preferred : dates[0].value;
      const browseEnd = lastBrowseMonth(result.today, dates[dates.length - 1].value);
      this.setData({
        today: result.today,
        endDate: dates[dates.length - 1].value,
        selected,
        month: this.data.month >= result.today.slice(0, 7) && this.data.month <= browseEnd
          ? this.data.month : selected.slice(0, 7),
        loading: false,
        pricesLoading: true,
      });
      this.render();
      await this.loadMonth();
    } catch (error) {
      if (epoch === this._epoch && startedToken === token()) this.setData({ error: message(error) });
    } finally {
      if (epoch === this._epoch && startedToken === token()) {
        this.setData({ loading: false, pricesLoading: false });
      }
    }
  },
  async loadMonth() {
    const epoch = ++this._epoch;
    const startedToken = token();
    const { month, today, endDate, prices } = this.data;
    if (month < today.slice(0, 7) || month > endDate.slice(0, 7)) {
      this.setData({ pricesLoading: false });
      this.render();
      return;
    }
    const dates = dateChoices(today, endDate).filter(day =>
      day.value.startsWith(month) && !prices[day.value]);
    this.setData({ pricesLoading: dates.length > 0 });
    const updatedPrices = { ...prices };
    let cursor = 0;
    const worker = async () => {
      while (cursor < dates.length && epoch === this._epoch && startedToken === token()) {
        const day = dates[cursor++].value;
        let label = '重试';
        try {
          const query = 'date=' + encodeURIComponent(day) + '&from=' + encodeURIComponent(this._fromId)
            + '&to=' + encodeURIComponent(this._toId);
          const trips: QueryTrip[] = [];
          for (const id of this._routeIds) {
            const response = await request<{ route: PublicRoute; trips: QueryTrip[] }>(
              '/catalog/routes/' + encodeURIComponent(id) + '/trips?' + query,
            );
            if (response.route?.id !== id || !servesInterval(response.route, this._fromId, this._toId)) throw new Error('区间已调整');
            trips.push(...response.trips);
          }
          label = dayFareLabel(trips);
        } catch {
          // Keep failed dates distinct from days with no trips; retry reloads the calendar.
          label = '查询失败';
        }
        if (epoch !== this._epoch || startedToken !== token()) return;
        updatedPrices[day] = label;
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (epoch === this._epoch && startedToken === token()) {
      this.setData({ pricesLoading: false, prices: updatedPrices });
      this.render();
    }
  },
  pick(event: WechatMiniprogram.BaseEvent) {
    const date = String(event.currentTarget.dataset.date || '');
    if (this.data.cells.some(cell => cell.value === date && cell.enabled)) this.setData({ selected: date });
  },
  moveMonth(event: WechatMiniprogram.BaseEvent) {
    const delta = Number(event.currentTarget.dataset.delta);
    if (delta !== -1 && delta !== 1) return;
    const [year, month] = this.data.month.split('-').map(Number);
    const next = new Date(Date.UTC(year, month - 1 + delta, 1)).toISOString().slice(0, 7);
    if (next < this.data.today.slice(0, 7) || next > lastBrowseMonth(this.data.today, this.data.endDate)) return;
    this.setData({ month: next });
    this.render();
    return this.loadMonth();
  },
  today() {
    const { today, prices, selected } = this.data;
    this.setData({
      month: today.slice(0, 7),
      selected: prices[today] === '无班次' ? selected : today,
    });
    this.render();
    return this.loadMonth();
  },
  confirm() {
    const { selected, today, endDate, month, loading, error, prices } = this.data;
    if (loading || error || this._confirming || !selected || selected < today || selected > endDate) return;
    if (month > endDate.slice(0, 7) || prices[selected] === '无班次') return;
    this._confirming = true;
    if (this.data.choosingDate) {
      const query = 'id=' + encodeURIComponent(this._routeId)
        + '&fromId=' + encodeURIComponent(this._fromId)
        + '&toId=' + encodeURIComponent(this._toId)
        + '&date=' + encodeURIComponent(selected);
      wx.navigateTo({
        url: '/pages/bus-query/index?' + query + (this._allRoutes ? '&allRoutes=1' : ''),
        events: {
          dateSelected: (value: { date?: string }) => {
            const date = value.date || '';
            if (/^\d{4}-\d{2}-\d{2}$/.test(date) && date >= today && date <= endDate) {
              this.setData({ selected: date });
              this.getOpenerEventChannel?.().emit?.('dateSelected', { date });
            }
          },
        },
        success: () => {
          this.getOpenerEventChannel?.().emit?.('dateSelected', { date: selected });
        },
        fail: () => {
          this._confirming = false;
          wx.showToast({ title: '班次列表打开失败，请重试', icon: 'none' });
        },
      });
      return;
    }
    const channel = this.getOpenerEventChannel?.();
    if (!channel?.emit) {
      this._confirming = false;
      wx.showToast({ title: '请从班次列表打开日历', icon: 'none' });
      return;
    }
    channel.emit('dateConfirmed', {
      routeId: this._routeId,
      fromId: this._fromId,
      toId: this._toId,
      date: selected,
    });
    wx.navigateBack({
      delta: 1,
      fail: () => {
        this._confirming = false;
        wx.showToast({ title: '请返回班次列表重新选择日期', icon: 'none' });
      },
    });
  },
});

