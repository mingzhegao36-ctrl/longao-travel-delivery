import { servesInterval } from '../../utils/bus-query';
import { openRefundRules, closeRefundRules } from '../../utils/refund-rules';
import { chinaDate, canBookRoute, type RouteList, type PublicRoute } from '../../utils/catalog';
import { dialCustomerService } from '../../utils/customer-service';
import { chinaTime, journeySeats, type OrderSummary } from '../../utils/bus-orders';
import { message, request, token, localPreview, ensureSilentWechatLogin, onSessionChange, type Profile } from '../../utils/session';
import { featuredHomeCards, homeEntry, shortcuts, type FeaturedHomeSettings } from '../../utils/home';
import {
  quickEndDate,
  quickWeekday,
  resolveQuickDate,
  resolveQuickSearch,
  type QuickPreference,
  type QuickRouteState,
  type QuickStationOption,
} from '../../utils/home-quick-search';

interface HomeJourney {
  id: string;
  title: string;
  passengerCount: number;
}

type HomeShortcut = { key: string; title: string; target: string; icon: string; picture: string };
interface HomeSettings extends FeaturedHomeSettings {
  version: number;
  background: string;
  appearance?: { layout: string; images: Record<string, string> };
  entries: { key: string; title?: string; icon: string; visible: boolean }[];
}

function groupShortcuts(entries: HomeShortcut[]) {
  const core = ['bus', 'rental', 'charter', 'freight'];
  return [
    { key: 'core', title: '核心出行', entries: entries.filter(entry => core.includes(entry.target)) },
    { key: 'services', title: '常用服务', entries: entries.filter(entry => !core.includes(entry.target)) },
  ].filter(group => group.entries.length > 0);
}

Page({
  onShareAppMessage() {
    return {
      title: '龙奥出行 · 旅游直通车',
      path: '/pages/home/index',
      imageUrl: '/assets/home/service-bus-snow.jpg',
    };
  },
  onShareTimeline() {
    return {
      title: '龙奥出行 · 旅游直通车',
      query: '',
      imageUrl: '/assets/brand/longao-logo.png',
    };
  },
  closeRefundRules() { closeRefundRules(this); },
  _epoch: 0,
  _visible: false,
  _lastToken: '',
  _navigation: 0,
  _opening: false,
  _recommendationRequest: 0,
  _quickRoutes: [] as PublicRoute[],
  _preference: null as QuickPreference | null,
  _unsubscribe: null as (() => void) | null,
  _homeRequest: null as { epoch: number; promise: Promise<HomeSettings> } | null,
  data: {
    refundRulesMode: '',
    quickRoute: null as QuickRouteState | null,
    reverseRoute: null as QuickRouteState | null,
    fromOptions: [] as QuickStationOption[],
    toOptions: [] as QuickStationOption[],
    stationSheet: '',
    selectedDate: chinaDate(),
    endDate: chinaDate(),
    today: chinaDate(),
    weekday: '周' + '日一二三四五六'[new Date(chinaDate() + 'T00:00:00Z').getUTCDay()],
    shortcuts: shortcuts.map(entry => ({ ...entry, target: entry.key, icon: entry.key, picture: '' })),
    shortcutGroups: groupShortcuts(shortcuts.map(entry => ({
      ...entry, target: entry.key, icon: entry.key, picture: '',
    }))),
    recommendations: [] as ReturnType<typeof featuredHomeCards>,
    homeRefreshing: false,
    recommendationsLoading: false,
    recommendationsError: '',
    background: 'service-bus-snow',
    bannerPicture: '',
    compact: false,
    busVisible: true,
    busTitle: '旅游直通车',
    headerHeight: 92,
    logoTop: 50,
    local: localPreview(),
    journey: null as HomeJourney | null,
    journeyError: '',
    loggedIn: false,
  },
  onLoad() {
    this._lastToken = token();
    this._unsubscribe = onSessionChange(() => {
      const next = token();
      if (this._lastToken && this._lastToken !== next) {
        this._navigation++;
        this._opening = false;
        this._preference = null;
        this.resetQuickSearch();
        this.setData({ selectedDate: this.data.today, weekday: quickWeekday(this.data.today) });
      }
      this._lastToken = next;
      this.setData({ journey: null, journeyError: '', loggedIn: !!next });
      if (!this._visible) return;
      if (this._quickRoutes.length && !this.data.homeRefreshing) {
        void this.load();
        void this.loadAppearance(this._epoch);
      } else {
        void this.reloadHome();
      }
    });
    const capsule = wx.getMenuButtonBoundingClientRect();
    if (capsule.top > 0 && capsule.bottom > capsule.top) {
      this.setData({
        headerHeight: capsule.bottom + 12,
        logoTop: capsule.top + (capsule.height - 27) / 2,
      });
    }
  },
  onShow() {
    this._opening = false;
    this._visible = true;
    void ensureSilentWechatLogin();
    void this.reloadHome();
  },
  refreshHome() {
    if (this.data.homeRefreshing) return;
    this.setData({ homeRefreshing: true });
    return this.reloadHome();
  },
  async reloadHome() {
    const journey = this.load();
    const epoch = this._epoch;
    try {
      await Promise.all([journey, this.loadAppearance(epoch), this.loadRecommendations(epoch)]);
    } finally {
      if (epoch === this._epoch && this.data.homeRefreshing) this.setData({ homeRefreshing: false });
    }
  },
  onHide() {
    this._visible = false;
    this._epoch++;
    this._homeRequest = null;
    this.resetQuickSearch();
    this.setData({ journey: null, journeyError: '', recommendations: [], recommendationsLoading: false, homeRefreshing: false });
  },
  onUnload() {
    this._navigation++;
    this._unsubscribe?.();
    this._unsubscribe = null;
    this.onHide();
  },
  async load() {
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({ journey: null, journeyError: '', loggedIn: !!startedToken });
    await this.loadJourney(epoch, startedToken);
  },
  homeSettings(epoch: number) {
    if (this._homeRequest?.epoch !== epoch) {
      this._homeRequest = { epoch, promise: request<HomeSettings>('/mini/home') };
    }
    return this._homeRequest.promise;
  },
  async loadAppearance(epoch: number) {
    const startedToken = token();
    try {
      const result = await this.homeSettings(epoch);
      if (epoch !== this._epoch || startedToken !== token() || !Array.isArray(result.entries)) return;
      const entries: HomeShortcut[] = [];
      for (const item of result.entries) {
        const entry = shortcuts.find(option => option.key === item?.key);
        if (!entry || !item.visible || entries.some(other => other.key === entry.key)) continue;
        const icon = shortcuts.some(option => option.key === item.icon) ? item.icon : entry.key;
        entries.push({
          key: entry.key, target: entry.key, title: item.title || entry.title,
          icon, picture: result.appearance?.images?.[entry.key] || '',
        });
      }
      const background = ['service-bus-snow', 'hero-harbin-snow', 'snow-hero'].includes(result.background)
        ? result.background : 'service-bus-snow';
      this.setData({ shortcuts: entries, shortcutGroups: groupShortcuts(entries), background,
        compact: result.appearance?.layout === 'compact',
        bannerPicture: result.appearance?.images?.banner || '', busTitle: entries.find(item => item.target === 'bus')?.title || '旅游直通车', busVisible: entries.some(item => item.target === 'bus') });
    } catch {
      // Keep the packaged home available if settings cannot be loaded.
    }
  },
  retryRecommendations() {
    this._homeRequest = null;
    void this.loadRecommendations(this._epoch);
  },
  async loadRecommendations(epoch: number) {
    const startedToken = token();
    const sequence = ++this._recommendationRequest;
    const current = () => epoch === this._epoch && startedToken === token() && sequence === this._recommendationRequest;
    this.resetQuickSearch();
    this.setData({ recommendationsLoading: true, recommendationsError: '', recommendations: [] });
    try {
      const [directory, config] = await Promise.all([
        request<RouteList>('/catalog/routes').then(value => ({ value, error: '' }), error => ({
          value: undefined, error: message(error),
        })),
        this.homeSettings(epoch).then(settings => ({ settings, error: '' }), error => ({
          settings: undefined, error: message(error),
        })),
      ]);
      if (!current()) return;
      const result = directory.value;
      const settings = config.settings;
      const recommendations = featuredHomeCards(settings, result, localPreview());
      const localDirectory = localPreview() && result?.dataMode === 'local-persisted-demo';
      const needsLegacyCatalog = !settings?.recommendedRoutes && !!settings?.featuredRouteIds?.length;
      const recommendationsError = (localDirectory ? '' : config.error) || (needsLegacyCatalog ? directory.error : '');
      this._quickRoutes = result?.routes.filter(route =>
        route.tripCount > 0 && route.bookingAccess !== 'TEST_ONLY'
        && canBookRoute(localPreview(), result.dataMode, result.bookingEnabled, route)) ?? [];
      const today = result?.today || chinaDate();
      const endDate = quickEndDate(today, result?.endDate);
      const selectedDate = resolveQuickDate(today, endDate, this._preference?.date);
      this.setData({
        recommendations, recommendationsError, today, endDate, selectedDate,
        weekday: quickWeekday(selectedDate),
        ...resolveQuickSearch(this._quickRoutes, this._preference ?? undefined),
      });
    } catch (error) {
      if (current()) {
        this.setData({ recommendationsError: message(error) });
      }
    } finally {
      if (current()) {
        this.setData({ recommendationsLoading: false });
      }
    }
  },
  resetQuickSearch() {
    this._quickRoutes = [];
    this.setData({
      quickRoute: null, reverseRoute: null, stationSheet: '', fromOptions: [], toOptions: [],
    });
  },
  openQuickSheet(event: WechatMiniprogram.BaseEvent) {
    const field = event.currentTarget.dataset.field;
    if (field !== 'from' && field !== 'to') return;
    if (!this.data.quickRoute) {
      if (!this.data.recommendationsLoading) wx.navigateTo({ url: '/pages/bus/index' });
      return;
    }
    this.setData({ stationSheet: field });
  },
  closeQuickSheet() {
    this.setData({ stationSheet: '' });
  },
  stopSheetTouch() {},
  chooseQuickOption(event: WechatMiniprogram.BaseEvent) {
    const { quickRoute, stationSheet, fromOptions, toOptions } = this.data;
    if (!quickRoute || !stationSheet) return;
    const from = stationSheet === 'from';
    const id = event.currentTarget.dataset.id;
    if (!(from ? fromOptions : toOptions).some(option => option.id === id)) return;
    this.applyQuickSearch({
      routeId: quickRoute.id,
      fromId: from ? id : quickRoute.fromId,
      toId: from ? quickRoute.toId : id,
      date: this.data.selectedDate,
    });
  },
  swapQuickStations() {
    const reverse = this.data.reverseRoute;
    if (!reverse) return;
    this.applyQuickSearch({ ...reverse, routeId: reverse.id, date: this.data.selectedDate });
  },
  applyQuickSearch(preference: QuickPreference) {
    const next = resolveQuickSearch(this._quickRoutes, preference);
    const route = next.quickRoute;
    if (!route) return;
    this._preference = {
      routeId: route.id, fromId: route.fromId, toId: route.toId, date: preference.date,
    };
    this.setData({ ...next, stationSheet: '' });
  },
  chooseQuickDate() {
    this.openQuickPage(true);
  },
  queryTickets() {
    this.openQuickPage(false);
  },
  openQuickPage(calendar: boolean) {
    if (this._opening || this.data.recommendationsLoading) return;
    const { quickRoute: route, selectedDate, today, endDate } = this.data;
    const navigation = ++this._navigation;
    this._opening = true;
    const accept = (value: Partial<QuickPreference>) => {
      if (!route || navigation !== this._navigation || !value?.date) return;
      if (calendar && (value.routeId !== route.id || value.fromId !== route.fromId || value.toId !== route.toId)) return;
      const date = value.date;
      if (resolveQuickDate(today, endDate, date) !== date) return;
      this._preference = { routeId: route.id, fromId: route.fromId, toId: route.toId, date };
      this.setData({ selectedDate: date, weekday: quickWeekday(date) });
    };
    const multiple = route && this._quickRoutes.filter(item => servesInterval(item, route.fromId, route.toId)).length > 1;
    const path = calendar ? '/pages/bus-calendar/index' : '/pages/bus-query/index';
    wx.navigateTo({
      url: route ? path + '?id=' + encodeURIComponent(route.id)
        + '&fromId=' + encodeURIComponent(route.fromId)
        + '&toId=' + encodeURIComponent(route.toId)
        + '&date=' + encodeURIComponent(selectedDate) + (multiple ? '&allRoutes=1' : '') : '/pages/bus/index',
      events: calendar ? { dateConfirmed: accept } : { dateSelected: accept },
      fail: () => {
        if (navigation !== this._navigation) return;
        this._opening = false;
        wx.showToast({ title: '页面打开失败，请重试', icon: 'none' });
      },
    });
  },
  async loadJourney(epoch: number, startedToken: string) {
    if (!startedToken) return;
    try {
      const profile = await request<Profile>('/auth/me');
      if (epoch !== this._epoch || startedToken !== token() || profile.role !== 'USER') return;
      let cursor = '';
      let order: OrderSummary | undefined;
      const visited = new Set<string>();
      do {
        const query = cursor ? '?before=' + encodeURIComponent(cursor) : '';
        const result = await request<{ orders: OrderSummary[]; nextCursor?: string }>('/orders/bus' + query);
        if (epoch !== this._epoch || startedToken !== token()) return;
        for (const candidate of result.orders) {
          const departure = Date.parse(candidate.departureAt);
          if (journeySeats(candidate) > 0 && departure > Date.now()
            && (!order || departure < Date.parse(order.departureAt))) order = candidate;
        }
        cursor = result.nextCursor || '';
        if (visited.has(cursor)) throw new Error('行程分页已变化，请刷新');
        visited.add(cursor);
      } while (cursor);
      if (order) {
        this.setData({ journey: {
          id: order.id,
          title: chinaTime(order.departureAt) + ' ' + order.fromName + ' → ' + order.toName,
          passengerCount: journeySeats(order),
        } });
      }
    } catch (error) {
      if (epoch === this._epoch && startedToken === token()) this.setData({ journeyError: message(error) });
    }
  },
  openEntry(event: WechatMiniprogram.BaseEvent) {
    const key = String(event.currentTarget.dataset.key || '');
    if (key === 'rebookings' || key.split('?')[0] === '/pages/rebookings/index') {
      openRefundRules(this, 'rebooking');
      return;
    }
    const route = this.data.recommendations.find(item => item.entry === key);
    if (route) {
      wx.navigateTo({ url: route.entry });
      return;
    }
    if (key === 'contact') {
      dialCustomerService();
      return;
    }
    const url = homeEntry(key);
    if (url) {
      wx.navigateTo({ url });
      return;
    }
    const entry = this.data.shortcuts.find(item => item.key === key)
      || shortcuts.find(item => item.key === key);
    if (entry) {
      wx.showModal({
        title: entry.title,
        content: '该服务暂未开放，敬请期待。',
        showCancel: false,
      });
    }
  },
  orders() {
    wx.switchTab({ url: '/pages/orders/index' });
  },
  login() {
    wx.navigateTo({ url: '/pages/login/index?returnTo=orders' });
  },
  tickets() {
    if (this.data.journey) {
      wx.navigateTo({ url: '/pages/bus-tickets/index?id=' + encodeURIComponent(this.data.journey.id) });
    }
  },
});
