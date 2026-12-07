import { BadRequestException } from '@nestjs/common';
export interface StationCoordinates {
  latitude?: number;
  longitude?: number;
}
export function stationCoordinates(input: Record<string, unknown>): StationCoordinates {
  const empty = (value: unknown) => value === undefined || value === null || value === '';
  if (empty(input.latitude) && empty(input.longitude))
    return {};
  const valid = (value: unknown, limit: number): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit
    && Number(value.toFixed(6)) === value;
  if (!valid(input.latitude, 90) || !valid(input.longitude, 180)) {
    throw new BadRequestException('请同时填写有效的 GCJ-02 经纬度，纬度范围 -90 至 90，经度范围 -180 至 180，最多6位小数');
  }
  return { latitude: input.latitude, longitude: input.longitude };
}
