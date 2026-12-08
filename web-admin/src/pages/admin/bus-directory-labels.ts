import type { Catalog, Route } from '@/lib/longao/types';

export function routeLabel(route: Route, catalog: Catalog) {
  const stop = (id: string) => catalog.stations.find(s => s.id === id)?.name ?? '历史站点';
  return catalog.routes.filter(r => r.name === route.name).length > 1
    ? route.name + ' · ' + route.stationIds.map(stop).join(' → ') : route.name;
}
export function localDay() {
  return new Date(Date.now() + 28800000).toISOString().slice(0, 10);
}
