import { canBookRoute, price, type PublicRoute, type RouteList } from './catalog';

export interface HomeRouteCard {
  id: string;
  name: string;
  nextDate: string;
}

export interface FeaturedHomeSettings {
  featuredRouteIds?: string[];
  recommendedRouteIds?: string[];
  recommendedRoutes?: HomeRouteCard[];
}

export function featuredHomeCards(settings: FeaturedHomeSettings | undefined, directory: RouteList | undefined, local: boolean) {
  if (!settings?.featuredRouteIds?.length) return [];
  const selected = settings.featuredRouteIds;
  // Older APIs return selected IDs without card details. An empty selection always stays empty.
  const source = settings.recommendedRoutes ?? directory?.routes.filter(route =>
    route.stations.length > 1 && route.tripCount > 0 && route.bookingAccess === 'PUBLIC'
    && canBookRoute(local, directory.dataMode, directory.bookingEnabled, route)) ?? [];
  const byId = new Map(source.map(route => [route.id, route]));
  const eligible = new Set(settings.recommendedRouteIds ?? selected);
  const cards: (HomeRouteCard & { entry: string })[] = [];
  for (const id of new Set(selected)) {
    const route = byId.get(id);
    if (route && eligible.has(id)) cards.push({
      id, name: route.name, nextDate: route.nextDate,
      entry: '/pages/bus-stations/index?id=' + encodeURIComponent(id),
    });
    if (cards.length === 5) break;
  }
  return cards;
}

export interface HomeDestination {
  key: string;
  routeId: string;
  fromId: string;
  toId: string;
  fromName: string;
  name: string;
  routeText: string;
  summary: string;
  photo: string;
  credit: string;
  fare: string;
  tripCount: number;
  priceError: boolean;
}

export interface HomeTrips {
  trips: { fareFen: number; remaining: number | null }[];
}

export const shortcuts = [
  { key: 'bus', title: '旅游直通车' },
  { key: 'rental', title: '龙奥租车' },
  { key: 'charter', title: '旅游包车' },
  { key: 'freight', title: '直通车运货' },
  { key: 'official', title: '公务用车' },
  { key: 'contact', title: '客服电话' },
  { key: 'fuel', title: '实时油价' },
  { key: 'transit', title: '克山公交' },
  { key: 'rental-link', title: '租车一键通' },
  { key: 'heilongjiang', title: '龘龙江' },
  { key: 'bus-brothers', title: '巴士兄弟' },
  { key: 'office', title: '内部办公' },
];

export function homeDestinations(routes: PublicRoute[]): HomeDestination[] {
  const publicRoutes = routes.filter(route => route.bookingAccess === 'PUBLIC');
  const visibleRoutes = publicRoutes.length ? publicRoutes : routes;
  return visibleRoutes.reduce<HomeDestination[]>((destinations, route) => {
    const intervals = route.intervalFares || [];
    const pairs = route.stations.reduce<{ from: PublicRoute['stations'][number]; to: PublicRoute['stations'][number] }[]>(
      (result, from, index) => result.concat(route.stations.slice(index + 1).reverse()
        .filter(to => intervals.some(fare => fare.fromId === from.id && fare.toId === to.id))
        .map(to => ({ from, to }))), [],
    );
    return destinations.concat(pairs.map(({ from, to }) => {
      let photo = '';
      let credit = '';
      if (to.name.includes('雪乡')) {
        photo = 'xuexiang.jpg';
        credit = 'Chen Wu · CC BY 2.0';
      } else if (to.name.includes('亚布力')) {
        photo = 'yabuli2.jpg';
        credit = 'Ski China · CC BY 2.0';
      } else if (to.name.includes('哈尔滨')) {
        photo = 'zhongyang.jpg';
        credit = '闫恩铭 · CC BY-SA 4.0';
      }
      return {
        key: route.id + ':' + from.id + ':' + to.id,
        routeId: route.id,
        fromId: from.id,
        toId: to.id,
        fromName: from.name,
        name: to.name,
        routeText: from.name + ' → ' + to.name,
        summary: route.name,
        photo,
        credit,
        fare: '',
        tripCount: 0,
        priceError: false,
      };
    }));
  }, []);
}

export function homeCards(destinations: HomeDestination[]): HomeDestination[] {
  return destinations.filter((item, index) => destinations.findIndex(other =>
    other.routeId === item.routeId && other.toId === item.toId) === index);
}

export function homeStationChoices(destinations: HomeDestination[], selected: HomeDestination) {
  const route = destinations.filter(item => item.routeId === selected.routeId);
  const fromChoices = route.filter((item, index) => route.findIndex(other => other.fromId === item.fromId) === index)
    .map(item => ({ id: item.fromId, name: item.fromName }));
  const toChoices = route.filter(item => item.fromId === selected.fromId)
    .map(item => ({ id: item.toId, name: item.name }));
  return {
    fromChoices,
    toChoices,
    fromIndex: fromChoices.findIndex(item => item.id === selected.fromId),
    toIndex: toChoices.findIndex(item => item.id === selected.toId),
  };
}

export function homeTripPath(destination: HomeDestination, date: string): string {
  const query = 'date=' + encodeURIComponent(date)
    + '&from=' + encodeURIComponent(destination.fromId)
    + '&to=' + encodeURIComponent(destination.toId);
  return '/catalog/routes/' + encodeURIComponent(destination.routeId) + '/trips?' + query;
}

export function withHomeFare(destination: HomeDestination, result: HomeTrips): HomeDestination {
  const fares = result.trips.map(trip => trip.fareFen)
    .filter(fare => Number.isSafeInteger(fare) && fare >= 0);
  return {
    ...destination,
    fare: fares.length ? price(Math.min(...fares)) : '',
    tripCount: result.trips.length,
    priceError: false,
  };
}

export function homeQueryUrl(destination: HomeDestination, date: string): string {
  return '/pages/bus-query/index?id=' + encodeURIComponent(destination.routeId)
    + '&fromId=' + encodeURIComponent(destination.fromId)
    + '&toId=' + encodeURIComponent(destination.toId)
    + '&date=' + encodeURIComponent(date);
}

export function homeEntry(key: string): string {
  const routes: Record<string, string> = {
    bus: '/pages/bus/index',
    support: '/pages/operations/index?section=support',
    office: '/pages/login/index?returnTo=workbench&office=1',
    refunds: '/pages/refunds/index',
  };
  return routes[key] || '';
}

export function homeDateLabel(date: string): string {
  const parsed = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime())) return '';
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return (parsed.getUTCMonth() + 1) + '月' + parsed.getUTCDate() + '日 ' + weekdays[parsed.getUTCDay()];
}
