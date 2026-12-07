import { request, message, localPreview } from '../../utils/session';
import { canBookRoute, type RouteList, type PublicRoute } from '../../utils/catalog';
Page({
  _epoch: 0,
  data: { dataMode: '', bookingEnabled:false, loading: true, error: '', routes: [] as (PublicRoute & { stopText: string })[] },
  onShow() { void this.load(); },
  onHide() { this._epoch++; },
  onUnload() { this._epoch++; },
  async onPullDownRefresh() { try { await this.load(); } finally { wx.stopPullDownRefresh(); } },
  async load() {
    const epoch = ++this._epoch;
    this.setData({ loading: true, error: '', routes: [] });
    try {
      const result = await request<RouteList>('/catalog/routes');
      if (epoch !== this._epoch) return;
      this.setData({
        dataMode: result.dataMode || '',
        bookingEnabled: result.routes.some(route => canBookRoute(localPreview(), result.dataMode, result.bookingEnabled, route)),
        routes: result.routes.map(route => ({
          ...route,
          stopText: route.stations.map(station => station.name).join(' → '),
        })),
      });
    } catch (error) { if (epoch === this._epoch) this.setData({ error: message(error) }); }
    finally { if (epoch === this._epoch) this.setData({ loading: false }); }
  },
  openRoute(event: WechatMiniprogram.BaseEvent) { wx.navigateTo({ url: `/pages/bus-stations/index?id=${encodeURIComponent(String(event.currentTarget.dataset.id))}` }); },
});
