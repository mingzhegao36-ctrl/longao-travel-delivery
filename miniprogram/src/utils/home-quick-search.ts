import type { PublicRoute } from './catalog';

export interface QuickStationOption {
  id: string;
  name: string;
}

export interface QuickRouteState {
  id: string;
  fromId: string;
  toId: string;
  fromName: string;
  toName: string;
}

export interface QuickPreference {
  routeId: string;
  fromId: string;
  toId: string;
  date: string;
}

export interface QuickSearchState {
  quickRoute: QuickRouteState | null;
  fromOptions: QuickStationOption[];
  toOptions: QuickStationOption[];
  reverseRoute: QuickRouteState | null;
}

interface OpenPair extends QuickRouteState {
  fullSpan: boolean;
}

function collectOpenPairs(routes: PublicRoute[]): OpenPair[] {
  const pairs: OpenPair[] = [];
  for (const route of routes) {
    if (!route.intervalFares?.length || route.stations.length < 2) continue;
    for (let i = 0; i < route.stations.length; i++) {
      const from = route.stations[i];
      for (let j = 0; j < route.stations.length; j++) {
        const to = route.stations[j];
        const open = route.intervalFares.some(fare => fare.fromId === from.id && fare.toId === to.id);
        if (!open || (j <= i && !route.historicalDirections?.some(([a,b]) => a === from.id && b === to.id))) continue;
        pairs.push({
          id: route.id,
          fromId: from.id,
          toId: to.id,
          fromName: from.name,
          toName: to.name,
          fullSpan: i === 0 && j === route.stations.length - 1,
        });
      }
    }
  }
  return pairs;
}

function toQuickRoute(pair: OpenPair): QuickRouteState {
  return {
    id: pair.id,
    fromId: pair.fromId,
    toId: pair.toId,
    fromName: pair.fromName,
    toName: pair.toName,
  };
}

export function resolveQuickSearch(
  routes: PublicRoute[],
  preferred?: Partial<QuickPreference>,
): QuickSearchState {
  const pairs = collectOpenPairs(routes);
  if (!pairs.length) {
    return { quickRoute: null, fromOptions: [], toOptions: [], reverseRoute: null };
  }
  const fromOptions: QuickStationOption[] = [];
  for (const pair of pairs) {
    if (!fromOptions.some(item => item.id === pair.fromId)) {
      fromOptions.push({ id: pair.fromId, name: pair.fromName });
    }
  }
  const chosen = (preferred?.routeId && preferred.fromId && preferred.toId
    ? pairs.find(p => p.id === preferred.routeId && p.fromId === preferred.fromId && p.toId === preferred.toId)
    : undefined)
    || (preferred?.fromId && preferred.toId
      ? pairs.find(p => p.fromId === preferred.fromId && p.toId === preferred.toId)
      : undefined)
    || (preferred?.fromId
      ? pairs.find(p => p.fromId === preferred.fromId && p.fullSpan)
        || pairs.find(p => p.fromId === preferred.fromId)
      : undefined)
    || pairs.find(p => p.id === pairs[0].id && p.fullSpan)
    || pairs[0];
  const toOptions: QuickStationOption[] = [];
  for (const pair of pairs) {
    if (pair.fromId === chosen.fromId && !toOptions.some(item => item.id === pair.toId)) {
      toOptions.push({ id: pair.toId, name: pair.toName });
    }
  }
  const reverse = pairs.find(p => p.fromId === chosen.toId && p.toId === chosen.fromId);
  return {
    quickRoute: toQuickRoute(chosen),
    fromOptions,
    toOptions,
    reverseRoute: reverse ? toQuickRoute(reverse) : null,
  };
}

export function quickWeekday(date: string): string {
  const parsed = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(parsed)) return '';
  return '周' + '日一二三四五六'[new Date(parsed).getUTCDay()];
}

function validDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function quickEndDate(today: string, endDate?: string): string {
  if (endDate) return validDay(endDate) && endDate >= today ? endDate : today;
  // Match the query page's 21-day window for older directories.
  return new Date(Date.parse(today + 'T00:00:00Z') + 20 * 86400000).toISOString().slice(0, 10);
}

export function resolveQuickDate(today: string, endDate: string, preferredDate?: string): string {
  return preferredDate && validDay(preferredDate) && preferredDate >= today && preferredDate <= endDate
    ? preferredDate : today;
}
