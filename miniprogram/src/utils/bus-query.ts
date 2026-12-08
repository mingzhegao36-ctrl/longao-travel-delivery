import { type PublicRoute } from './catalog';
import { chinaTime } from './bus-orders';

export function tripPresentation(trip: QueryTrip) {
  const departure = Date.parse(trip.departureAt);
  const arrival = Date.parse(trip.arrivalAt || '');
  const minutes = Math.round((arrival - departure) / 60000);
  const valid = Number.isFinite(minutes) && minutes >= 0;
  const start = chinaTime(trip.departureAt);
  const end = valid ? chinaTime(trip.arrivalAt || '') : '';
  const days = valid ? Math.round((Date.parse(end.slice(0, 10)) - Date.parse(start.slice(0, 10))) / 86400000) : 0;
  return {
    arrivalTime: valid ? end.slice(11, 16) : '待定',
    arrivalDay: days === 1 ? '次日' : days > 1 ? `${days}天后` : '',
    duration: valid ? `${Math.floor(minutes / 60)}小时${minutes % 60 ? `${minutes % 60}分` : ''}` : '时长待定',
  };
}

export interface QueryTrip {
  id: string;
  departureAt: string;
  arrivalAt?: string;
  cutoffAt: string;
  fareFen: number;
  remaining: number | null;
  bookingEnabled?: boolean;
  salesPaused?: boolean;
  paymentEnabled?: boolean;
  vehiclePlate?: string | null;
}
export interface DateChoice {
  value: string;
  label: string;
  weekday: string;
}

export interface StationChoice {
  id: string;
  name: string;
  index: number;
}

export function intervalChoices(route: PublicRoute, fromId: string, toId: string) {
  const intervals = route.stations.reduce<{
    from: PublicRoute['stations'][number];
    to: PublicRoute['stations'][number];
    fromIndex: number;
    toIndex: number;
  }[]>((result, from, fromIndex) => result.concat(route.stations
    .map((to, toIndex) => ({ from, to, fromIndex, toIndex }))
    .filter(interval => intervalOpen(route, interval.fromIndex, interval.toIndex))), []);
  const selected = intervals.find(interval => interval.from.id === fromId && interval.to.id === toId)
    || intervals.find(interval => interval.from.id === fromId)
    || intervals.find(interval => interval.fromIndex === 0 && interval.toIndex === route.stations.length - 1)
    || intervals[0];
  if (!selected) return null;
  const fromChoices: StationChoice[] = intervals.filter((interval, index) => intervals.findIndex(other =>
    other.fromIndex === interval.fromIndex) === index)
    .map(interval => ({ id: interval.from.id, name: interval.from.name, index: interval.fromIndex }));
  const toChoices: StationChoice[] = intervals.filter(interval => interval.fromIndex === selected.fromIndex)
    .map(interval => ({ id: interval.to.id, name: interval.to.name, index: interval.toIndex }));
  return {
    fromChoices,
    toChoices,
    fromChoiceIndex: fromChoices.findIndex(choice => choice.index === selected.fromIndex),
    toChoiceIndex: toChoices.findIndex(choice => choice.index === selected.toIndex),
    fromIndex: selected.fromIndex,
    toIndex: selected.toIndex,
  };
}

export function intervalOpen(route: PublicRoute, fromIndex: number, toIndex: number): boolean {
  const direction = toIndex > fromIndex || route.historicalDirections?.some(([a,b]) =>
    a === route.stations[fromIndex]?.id && b === route.stations[toIndex]?.id);
  return fromIndex >= 0 && toIndex >= 0 && !!direction && !!route.intervalFares?.some(fare =>
    fare.fromId === route.stations[fromIndex]?.id && fare.toId === route.stations[toIndex]?.id);
}

export function servesInterval(route: PublicRoute, from: string, to: string) {
  return intervalOpen(route, route.stations.findIndex(stop => stop.id === from), route.stations.findIndex(stop => stop.id === to));
}

export function dateChoices(start: string, end: string): DateChoice[] {
  const first = Date.parse(start + 'T00:00:00Z');
  const last = Date.parse(end + 'T00:00:00Z');
  if (!Number.isFinite(first) || !Number.isFinite(last) || first > last) return [];
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const choices: DateChoice[] = [];
  for (let timestamp = first; timestamp <= last; timestamp += 86400000) {
    const day = new Date(timestamp);
    const value = day.toISOString().slice(0, 10);
    choices.push({ value, label: value.slice(5), weekday: weekdays[day.getUTCDay()] });
  }
  return choices;
}

