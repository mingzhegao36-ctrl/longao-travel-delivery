import { vehicleConflict } from './trip-window.js';
import { cutoffBeforeDeparture } from './ticket-sale-settings.js';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import type { Route, Station, Trip } from './catalog.service.js';
import { routePublicSalesEnabled } from './bus-booking-access.js';

export type Item = Station | Route | Trip;
export const catalogKinds = ['stations', 'routes', 'trips'] as const;
export type Kind = typeof catalogKinds[number];
export type CatalogRow = { kind: Kind; body: Item };

export function setCatalogState(
  previous: Item | null, item: Item, paused: unknown, hidden?: unknown, publicSales?: unknown,
) {
  if (paused !== undefined && typeof paused !== 'boolean') {
    throw new BadRequestException('请选择是否暂停新售');
  }
  item.salesPaused = paused ?? previous?.salesPaused ?? false;
  if ('stationIds' in item) {
    if (publicSales !== undefined && typeof publicSales !== 'boolean') {
      throw new BadRequestException('请选择是否开放公开售票');
    }
    item.publicBookingEnabled = publicSales
      ?? (previous && 'stationIds' in previous ? routePublicSalesEnabled(previous) : false);
    if (hidden !== undefined && typeof hidden !== 'boolean') {
      throw new BadRequestException('请选择是否从小程序隐藏线路');
    }
    item.hiddenFromPublic = hidden ?? previous?.hiddenFromPublic ?? false;
    if (item.hiddenFromPublic) {
      item.salesPaused = true;
    }
  }
  if ('stopTimes' in item && previous?.salesPaused && !item.salesPaused &&
      Date.parse(item.stopTimes?.at(-2)?.departureAt ?? item.departureAt) - cutoffBeforeDeparture() <= Date.now()) {
    throw new ConflictException('已过截售时间，不能恢复开售');
  }
  if (!previous) return;
  // Sale status and a plate correction do not revoke the existing check-in assignment.
  const operational = (value: Item) => {
    const {
      version, updatedAt, checkinVersion, salesPaused, hiddenFromPublic,
      publicBookingEnabled, vehiclePlate, ...rest
    } = value as Trip;
    return rest;
  };
  item.checkinVersion = isDeepStrictEqual(operational(previous), operational(item))
    ? previous.checkinVersion ?? previous.version : item.version;
}

export function assertTripSlot(trip: Trip, trips: Trip[], previous?: Trip | null) {
  if (trip.enabled && trip.vehiclePlate) {
    const reason = vehicleConflict(trip.vehiclePlate, trip.capacity, trip.departureAt,
      trip.stopTimes?.at(-1)?.arrivalAt ?? trip.departureAt, trips.filter(other => other.id !== trip.id));
    if (reason) throw new ConflictException(reason);
  }
  // Permit unrelated repairs to existing legacy duplicates. Moving or enabling a trip must recheck its slot.
  const sameSlot = (other: Trip) => other.routeId === trip.routeId
    && Date.parse(other.departureAt) === Date.parse(trip.departureAt);
  if (previous && sameSlot(previous) && (!trip.enabled || previous.enabled)) return;
  if (trips.some(other => other.id !== trip.id && !other.suspension && !other.cancelledAt && sameSlot(other))) {
    throw new ConflictException('该线路同一发车时刻已有班次，请维护原班次');
  }
}

export function liveTripsFor(kind: Kind, id: string, routes: Route[], trips: Trip[], now = Date.now()) {
  const routeIds = new Set(routes.filter(route => kind === 'stations'
    ? route.stationIds.includes(id) : route.id === id).map(route => route.id));
  return trips.filter(trip => {
    const affected = kind === 'trips' ? trip.id === id : routeIds.has(trip.routeId);
    // Without a recorded terminal arrival, an origin departure alone cannot prove fulfilment has ended.
    const lastArrival = trip.stopTimes?.at(-1)?.arrivalAt ?? '';
    return affected && !(Date.parse(lastArrival) < now);
  });
}

export function ensureMayDeactivate(occupied: boolean) {
  if (occupied) {
    throw new ConflictException('未结束班次仍有占座或有效票，请先暂停新售；停运须先处置已有订单');
  }
}
