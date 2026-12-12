import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Trip } from './catalog.service.js';
import type { SqlExecutor } from './database.service.js';
import { vehiclePlate } from './catalog-schedule.js';

export interface FleetVehicle {
  deletedAt?: string;
  id: string;
  version: number;
  plate: string;
  name: string;
  seats: number;
  enabled: boolean;
  mileage: number;
  notes: string;
  blocks: { startAt: string; endAt: string; reason: string }[];
  updatedAt: string;
}
export function fleetInput(value: unknown): Omit<FleetVehicle, 'id' | 'updatedAt'> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('车辆表单无效');
  const data = value as Record<string, unknown>;
  const plate = vehiclePlate(data.plate);
  const text = (value: unknown, max: number, optional = false) => {
    if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > max || /[\u0000-\u001f]/.test(value)) {
      throw new BadRequestException('车辆文字信息无效');
    }
    return value.trim();
  };
  if (!plate || !Number.isSafeInteger(data.seats) || Number(data.seats) < 1 || Number(data.seats) > 200
    || !Number.isSafeInteger(data.mileage) || Number(data.mileage) < 0 || Number(data.mileage) > 10000000
    || !Number.isSafeInteger(data.version) || Number(data.version) < 0 || typeof data.enabled !== 'boolean'
    || !Array.isArray(data.blocks) || data.blocks.length > 100) throw new BadRequestException('车牌、座位、里程或版本无效');
  const blocks = data.blocks.map(value => {
    if (!value || typeof value !== 'object') throw new BadRequestException('不可用时段无效');
    const entry = value as Record<string, unknown>;
    const start = Date.parse(String(entry.startAt));
    const end = Date.parse(String(entry.endAt));
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new BadRequestException('不可用时段须填写有效起止时间');
    return { startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(), reason: text(entry.reason, 200) };
  });
  return { plate, name: text(data.name, 80), seats: Number(data.seats), enabled: data.enabled,
    mileage: Number(data.mileage), notes: text(data.notes ?? '', 500, true), version: Number(data.version), blocks };
}
export function assertFleetTrip(vehicle: FleetVehicle, trip: Trip, now = Date.now()) {
  if (!trip.enabled || trip.suspension || trip.vehiclePlate !== vehicle.plate) return;
  const start = Date.parse(trip.departureAt);
  const end = Date.parse(trip.stopTimes?.at(-1)?.arrivalAt || trip.departureAt);
  if (end < now) return;
  if (!vehicle.enabled) throw new ConflictException('车辆关联未结束班次（' + trip.departureAt.slice(0, 16).replace('T', ' ')
    + '），请先在班次管理更换车辆或解除安排');
  if (vehicle.seats < trip.capacity) throw new ConflictException('车辆座位少于班次计划容量');
  if (vehicle.blocks.some(block => Date.parse(block.startAt) < end && Date.parse(block.endAt) > start)) {
    throw new ConflictException('车辆保养或不可用时段与班次冲突');
  }
}
export async function checkFleetTrip(tx: SqlExecutor, appid: string, trip: Trip) {
  if (!trip.vehiclePlate || !trip.enabled) return;
  for (const vehicle of await readFleetVehicles(tx, appid)) assertFleetTrip(vehicle, trip);
}
export async function readFleetVehicles(tx: SqlExecutor, appid: string): Promise<FleetVehicle[]> {
  const rows = (await tx.query<{ body: FleetVehicle | string }>(
    "SELECT body FROM cloud_catalog_items WHERE appid=$1 AND kind='vehicles'", [appid],
  )).rows;
  return rows.map(row => typeof row.body === 'string' ? JSON.parse(row.body) as FleetVehicle : row.body)
    .filter(v => !v.deletedAt);
}
