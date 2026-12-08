import type { Trip } from './catalog.service.js';
import type { FleetVehicle } from './fleet-policy.js';

export function overlaps(start: string, end: string, otherStart: string, otherEnd: string) {
  return Date.parse(start) < Date.parse(otherEnd) && Date.parse(otherStart) < Date.parse(end);
}
export function activeTripWindow(trip: Trip, start: string, end: string) {
  return trip.enabled && !trip.suspension && !trip.archivedAt &&
    overlaps(start, end, trip.departureAt, trip.stopTimes?.at(-1)?.arrivalAt ?? trip.departureAt);
}
export function vehicleConflict(plate: string, capacity: number, start: string, end: string,
  trips: Trip[], vehicles?: FleetVehicle[]) {
  if (!plate) return '';
  const vehicle = vehicles?.find(item => item.plate === plate);
  if (vehicle && (!vehicle.enabled || capacity > vehicle.seats)) return '车辆已停用或座位数低于计划容量';
  if (vehicle?.blocks.some(block => overlaps(start, end, block.startAt, block.endAt))) return '车辆在该时段不可用';
  if (trips.some(trip => trip.vehiclePlate === plate && activeTripWindow(trip, start, end))) return '车辆已有重叠行程';
  return '';
}
