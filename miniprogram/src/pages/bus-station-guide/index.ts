import { navigateStation, stationMap } from '../../utils/location';
import { request, token, message } from '../../utils/session';
import { type RouteList, type Station } from '../../utils/catalog';

Page({
  _epoch: 0,
  _routeId: '',
  _stationId: '',
  data: { map: null as ReturnType<typeof stationMap>, loading: true, error: '', station: null as Station | null },
  onLoad(options: Record<string, string | undefined>) {
    this._routeId = options.id || '';
    this._stationId = options.stationId || '';
  },
  navigate() {
    if (this.data.station) void navigateStation(this.data.station);
  },
  onShow() {
    void this.load();
  },
  onHide() {
    this._epoch++;
  },
  onUnload() {
    this._epoch++;
  },
  async load() {
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({ map: null, loading: true, error: '', station: null });
    try {
      const result = await request<RouteList>('/catalog/routes');
      if (epoch !== this._epoch || startedToken !== token()) return;
      const station = result.routes.find(route => route.id === this._routeId)
        ?.stations.find(item => item.id === this._stationId);
      if (!station) throw new Error('站点已变更，请返回重选');
      this.setData({ station, map: stationMap(station) });
    } catch (error) {
      if (epoch === this._epoch && startedToken === token()) this.setData({ error: message(error) });
    } finally {
      if (epoch === this._epoch && startedToken === token()) this.setData({ loading: false });
    }
  },
});

