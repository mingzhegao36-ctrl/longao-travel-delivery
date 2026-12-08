import type { Catalog, CatalogItem, Kind, StopTime } from './types';

export function blankCatalogForm() {
  return { id: '', version: 0, enabled: true, salesPaused: false, vehiclePlate: '', name: '', city: '', travelMinutes: {} as Record<string, number>, address: '', guidance: '', latitude: '', longitude: '',
    stationIds: [] as string[], fares: [] as { fromId: string; toId: string; yuan: string }[],
    routeId: '', capacity: 45, fare: '0.00', hiddenFromPublic: false, publicBookingEnabled: true,
    originalTimes: [] as StopTime[],
    times: [] as { stationId: string; arrivalAt: string; departureAt: string }[] };
}
export type CatalogForm = ReturnType<typeof blankCatalogForm>;
export function yuanToFen(value: string) {
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(value)) throw new Error('票价须为非负金额，最多两位小数。');
  const [whole, cents = ''] = value.split('.');
  return Number(whole) * 100 + Number(cents.padEnd(2, '0'));
}
export function localTime(value: string) {
  return new Date(Date.parse(value) + 28800000).toISOString().slice(0, 16);
}
function editedStopTime(value: string) {
  const timestamp = value + ':00+08:00';
  if (!Number.isFinite(Date.parse(timestamp)) || localTime(timestamp) !== value) {
    throw new Error('请填写有效的北京时间，精确到分钟。');
  }
  return timestamp;
}
export function editCatalog(item?: CatalogItem, catalog?: Catalog): CatalogForm {
  const form = blankCatalogForm();
  if (!item) return form;
  Object.assign(form, { id: item.id, version: item.version, enabled: item.enabled, salesPaused: item.salesPaused === true });
  if ('name' in item) form.name = item.name;
  if (!('stationIds' in item) && !('routeId' in item)) Object.assign(form, { city: item.city ?? '', address: item.address ?? '', guidance: item.guidance ?? '',
    latitude: item.latitude === undefined ? '' : String(item.latitude),
    longitude: item.longitude === undefined ? '' : String(item.longitude) });
  if ('stationIds' in item) {
    form.publicBookingEnabled = item.publicBookingEnabled === true;
    form.hiddenFromPublic = item.hiddenFromPublic === true;
    form.stationIds = [...item.stationIds];
    for (const [i, id] of item.stationIds.entries()) form.travelMinutes[id] = item.travelMinutes?.[i] ?? 0;
    form.fares = (item.intervalFares || []).filter(fare => fare.fareFen > 0)
      .map(fare => ({ ...fare, yuan: (fare.fareFen / 100).toFixed(2) }));
    syncFares(form);
  }
  if ('routeId' in item) {
    Object.assign(form, { routeId: item.routeId, vehiclePlate: item.vehiclePlate || '', capacity: item.capacity, fare: (item.fareFen / 100).toFixed(2) });
    const stationIds = item.stopTimes?.map(stop => stop.stationId)
      ?? catalog?.routes.find(route => route.id === item.routeId)?.stationIds ?? [];
    form.originalTimes = item.stopTimes || [];
    form.times = stationIds.map(stationId => {
      const stop = item.stopTimes?.find(time => time.stationId === stationId);
      return { stationId, arrivalAt: stop?.arrivalAt ? localTime(stop.arrivalAt) : '',
        departureAt: stop?.departureAt ? localTime(stop.departureAt) : '' };
    });
  }
  return form;
}
export function syncFares(form: CatalogForm) {
  const before = form.fares;
  form.fares = form.stationIds.flatMap((fromId, i) => form.stationIds.slice(i + 1).map(toId => ({
    fromId, toId, yuan: before.find(f => f.fromId === fromId && f.toId === toId)?.yuan || '',
  })));
}
export function catalogPayload(kind: Kind, form: CatalogForm, catalog: Catalog) {
  if (kind === 'routes' && form.stationIds.some(id => !catalog.stations.some(s => s.id === id && !s.deleted))) {
    throw new Error('请先移除线路中的已删除站点');
  }
  const base = { enabled: form.enabled, salesPaused: form.salesPaused, ...(form.id ? { version: form.version } : {}) };
  if (kind === 'stations') return { ...base, name: form.name, city: form.city, address: form.address, guidance: form.guidance,
    ...coordinatePayload(form.latitude, form.longitude) };
  if (kind === 'routes') return {
    ...base, name: form.name, stationIds: form.stationIds,
    travelMinutes: form.stationIds.map((id, i) => i ? form.travelMinutes[id] ?? 0 : 0),
    hiddenFromPublic: form.hiddenFromPublic,
    publicBookingEnabled: form.publicBookingEnabled,
    salesPaused: form.hiddenFromPublic || form.salesPaused,
    intervalFares: form.fares.filter(fare => fare.yuan.trim() !== '').map(fare => {
      const fareFen = yuanToFen(fare.yuan.trim());
      if (fareFen <= 0) throw new Error('开放区间的票价须大于零，暂不售票请留空。');
      return { fromId: fare.fromId, toId: fare.toId, fareFen };
    }),
  };
  const route = catalog.routes.find(r => r.id === form.routeId);
  const expected = form.id && form.originalTimes.length ? form.originalTimes.map(stop => stop.stationId) : route?.stationIds;
  if (!route || form.times.length !== expected?.length) throw new Error('请选择线路并填写全部站点时刻。');
  if (form.times.some(t => !t.arrivalAt || !t.departureAt)) throw new Error('每个站点都需要到站和发车时刻。');
  const stopTimes = form.times.map((t, i) => {
    if (t.stationId !== expected[i]) throw new Error('线路站序已变化，请重新核对时刻。');
    const original = form.originalTimes.find(stop => stop.stationId === t.stationId);
    const first = i === 0, last = i === form.times.length - 1;
    const arrivalUnchanged = original && t.arrivalAt === localTime(original.arrivalAt);
    const departureUnchanged = original && t.departureAt === localTime(original.departureAt);
    if (original && (first ? departureUnchanged : last ? arrivalUnchanged : arrivalUnchanged && departureUnchanged)) return original;
    return {
      stationId: t.stationId,
      arrivalAt: !first && arrivalUnchanged ? original.arrivalAt : editedStopTime(first ? t.departureAt : t.arrivalAt),
      departureAt: !last && departureUnchanged ? original.departureAt : editedStopTime(last ? t.arrivalAt : t.departureAt),
    };
  });
  let previousDeparture = -Infinity;
  for (const stop of stopTimes) {
    const arrival = Date.parse(stop.arrivalAt), departure = Date.parse(stop.departureAt);
    if (!Number.isFinite(arrival) || !Number.isFinite(departure) || arrival > departure || arrival <= previousDeparture)
      throw new Error('到站不能晚于本站发车，下一站到达须晚于上一站发车。');
    previousDeparture = departure;
  }
  return { ...base, routeId: form.routeId, vehiclePlate: form.vehiclePlate.trim(), capacity: form.capacity,
    fareFen: form.id ? yuanToFen(form.fare) : (route.intervalFares.find(fare => fare.fareFen > 0)?.fareFen ?? 0), stopTimes };
}

export function coordinatePayload(latitude: string, longitude: string) {
  const lat = latitude.trim(), lon = longitude.trim();
  if (!lat && !lon) return {};
  const decimal = /^-?\d+(?:\.\d{1,6})?$/;
  if (!decimal.test(lat) || !decimal.test(lon) || Math.abs(Number(lat)) > 90 || Math.abs(Number(lon)) > 180) {
    throw new Error('请同时填写有效的 GCJ-02 经纬度，最多6位小数。');
  }
  return { latitude: Number(lat), longitude: Number(lon) };
}

export function routeStationChoices(catalog: Catalog, selected: string[]) {
  const ids = new Set(catalog.stations.filter(s => s.enabled && !s.deleted).map(s => s.id));
  for (const id of selected) ids.add(id);
  return [...ids];
}
