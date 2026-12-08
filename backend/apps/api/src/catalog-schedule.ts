import { vehicleConflict } from './trip-window.js';
import type { FleetVehicle } from './fleet-policy.js';
import { captureRoute } from './trip-route-plan.js';
import { cutoffBeforeDeparture, ticketSaleSettings } from './ticket-sale-settings.js';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Route, Station, Trip } from './catalog.service.js';
import { businessDate, validateFares, validateSchedule } from './sale-policy.js';

interface StopOffset {
  stationId: string;
  arrivalMinutes: number;
  departureMinutes: number;
}
export interface ScheduleInput {
  routeId: string;
  startDate: string;
  endDate: string;
  dates?: string[];
  departures: string[];
  capacity: number;
  vehiclePlate: string;
  stopOffsets: StopOffset[];
}
export interface ScheduleCandidate {
  date: string;
  departureAt: string;
  arrivalAt: string;
  status: 'CREATE' | 'EXISTS' | 'CUTOFF' | 'CONFLICT';
  reason?: string;
  tripId?: string;
  existingEnabled?: boolean;
}
export interface ScheduleResult {
  batchId: string;
  createdTripIds: string[];
  existingTripIds: string[];
  skippedCount: number;
  replayed: boolean;
}
export interface ScheduleReceipt {
  requestHash: string;
  result: ScheduleResult;
}
export const scheduleHash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function scheduleObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('请提交有效班次计划');
  }
  return value as Record<string, unknown>;
}
export function vehiclePlate(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.trim().length > 16 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new BadRequestException('车牌须为不超过16字的文本，可留空待定');
  }
  return value.trim().toUpperCase();
}
function dateValue(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
export function scheduleInput(value: unknown, checkCurrentLimits = true): ScheduleInput {
  const raw = scheduleObject(value);
  if (typeof raw.routeId !== 'string' || !raw.routeId || raw.routeId.length > 80
    || !dateValue(raw.startDate) || !dateValue(raw.endDate) || raw.startDate > raw.endDate) {
    throw new BadRequestException('请选择线路及有效起止日期');
  }
  const departures = raw.departures;
  if (!Array.isArray(departures) || departures.length < 1 || (checkCurrentLimits && departures.length > ticketSaleSettings().batchLimit)
    || departures.some(time => typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) {
    throw new BadRequestException('请填写有效发车时刻（00:00至23:59），至少一班');
  }
  if (new Set(departures).size !== departures.length) {
    throw new BadRequestException('发车时刻不能重复');
  }
  let dates: string[] | undefined;
  if (raw.dates !== undefined) {
    if (!Array.isArray(raw.dates) || !raw.dates.length
      || raw.dates.some(date => !dateValue(date) || date < String(raw.startDate) || date > String(raw.endDate))
      || new Set(raw.dates).size !== raw.dates.length) {
      throw new BadRequestException('指定日期须在起止范围内，不能重复');
    }
    dates = [...raw.dates].sort() as string[];
  }
  const days = dates?.length ?? (Date.parse(raw.endDate) - Date.parse(raw.startDate)) / 86400000 + 1;
  if (checkCurrentLimits && days * departures.length > ticketSaleSettings().batchLimit) {
    throw new BadRequestException(`每次最多发布${ticketSaleSettings().batchLimit}班，请缩短日期范围或减少时刻`);
  }
  if (!Number.isSafeInteger(raw.capacity) || Number(raw.capacity) < 1 || Number(raw.capacity) > 200) {
    throw new BadRequestException('计划容量须为1至200的整数');
  }
  if (!Array.isArray(raw.stopOffsets) || raw.stopOffsets.length < 2 || raw.stopOffsets.length > 30) {
    throw new BadRequestException('请填写全部站点的实际到发时间偏移');
  }
  const stopOffsets = raw.stopOffsets.map(value => {
    const stop = scheduleObject(value);
    if (typeof stop.stationId !== 'string' || !stop.stationId || stop.stationId.length > 80
      || !Number.isSafeInteger(stop.arrivalMinutes) || !Number.isSafeInteger(stop.departureMinutes)
      || Number(stop.arrivalMinutes) < 0 || Number(stop.departureMinutes) > 1440
      || Number(stop.arrivalMinutes) > Number(stop.departureMinutes)) {
      throw new BadRequestException('逐站到发时间须为距始发0至1440分钟的整数，发车不能早于到站');
    }
    return { stationId: stop.stationId, arrivalMinutes: Number(stop.arrivalMinutes),
      departureMinutes: Number(stop.departureMinutes) };
  });
  const terminal = stopOffsets[stopOffsets.length - 1];
  if (stopOffsets[0].arrivalMinutes !== 0 || stopOffsets[0].departureMinutes !== 0
    || terminal.arrivalMinutes <= 0 || terminal.departureMinutes !== terminal.arrivalMinutes) {
    throw new BadRequestException('始发站时间须为0，终点到发时间须一致且晚于始发');
  }
  return { routeId: raw.routeId, startDate: raw.startDate, endDate: raw.endDate,
    ...(dates ? { dates } : {}),
    departures: [...departures].sort() as string[], capacity: Number(raw.capacity),
    vehiclePlate: vehiclePlate(raw.vehiclePlate), stopOffsets };
}
export function scheduleCommand(value: unknown, actor: string, checkCurrentLimits = true) {
  const raw = scheduleObject(value);
  if (typeof raw.requestKey !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(raw.requestKey)
    || typeof raw.previewToken !== 'string' || !/^[a-f0-9]{64}$/.test(raw.previewToken)
    || typeof raw.reason !== 'string' || !raw.reason.trim() || raw.reason.trim().length > 200) {
    throw new BadRequestException('发布须带预览版本、请求标识及原因');
  }
  const input = scheduleInput(value, checkCurrentLimits);
  return { input, reason: raw.reason.trim(), previewToken: raw.previewToken,
    batchId: scheduleBatchId(actor, raw.requestKey),
    requestHash: scheduleHash({ input, reason: raw.reason.trim(), previewToken: raw.previewToken }) };
}
export function scheduleBatchId(actor: string, key: string) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(key)) throw new BadRequestException('请求标识无效');
  const digest = scheduleHash([actor, key]);
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
}
export function scheduleReplay(receipt: ScheduleReceipt | undefined, digest: string) {
  if (!receipt) return null;
  if (receipt.requestHash !== digest) throw new ConflictException('请求标识已用于其他发布内容');
  return { ...receipt.result, replayed: true };
}
function timestamp(date: string, departure: string, offset: number) {
  const milliseconds = Date.parse(`${date}T${departure}:00+08:00`) + offset * 60000;
  return new Date(milliseconds + 28800000).toISOString().slice(0, 19) + '+08:00';
}
export function scheduleStopTimes(input: ScheduleInput, date: string, departure: string) {
  return input.stopOffsets.map(stop => ({ stationId: stop.stationId,
    arrivalAt: timestamp(date, departure, stop.arrivalMinutes),
    departureAt: timestamp(date, departure, stop.departureMinutes) }));
}
export function previewSchedule(input: ScheduleInput, routes: Route[], stations: Station[], trips: Trip[], now = Date.now(), vehicles?: FleetVehicle[]) {
  const today = businessDate(now);
  if (input.startDate < today) {
    throw new BadRequestException('排班日期不能早于今天');
  }
  const route = routes.find(route => route.id === input.routeId);
  if (!route?.enabled || route.deleted || route.hiddenFromPublic || route.salesPaused || route.stationIds.some(id => !stations.find(stop => stop.id === id)?.enabled)) {
    throw new ConflictException('线路及全部站点须已启用');
  }
  validateFares(route.stationIds, route.intervalFares || [], true);
  if (!route.intervalFares?.some(fare => fare.fareFen > 0)) throw new ConflictException('请先配置实际开放区间及票价');
  validateSchedule(route.stationIds, scheduleStopTimes(input, input.startDate, input.departures[0]));
  const candidates: ScheduleCandidate[] = [];
  let lastArrival = 0;
  const first = Date.parse(input.startDate);
  const dates = input.dates ?? Array.from({ length: 1 + (Date.parse(input.endDate) - first) / 86400000 },
    (_, i) => new Date(first + i * 86400000).toISOString().slice(0, 10));
  for (const date of dates) {
    for (const departure of input.departures) {
      const stopTimes = scheduleStopTimes(input, date, departure);
      const departureAt = stopTimes[0].departureAt;
      const existing = trips.filter(trip => !trip.cancelledAt && !trip.suspension && trip.routeId === route.id
        && Date.parse(trip.departureAt) === Date.parse(departureAt));
      if (existing.length > 1) throw new ConflictException('同一线路发车时刻存在重复班次，请先核对');
      // Once origin boarding has closed, do not create a new trip in the past.
      const cutoff = Date.parse(departureAt) - cutoffBeforeDeparture();
      const prior = existing[0];
      const arrivalAt = prior ? prior.stopTimes?.at(-1)?.arrivalAt ?? '' : stopTimes.at(-1)!.arrivalAt;
      const reason = vehicleConflict(input.vehiclePlate, input.capacity, departureAt, arrivalAt, trips, vehicles)
        || (input.vehiclePlate && Date.parse(departureAt) < lastArrival ? '车辆与本批较早班次重叠' : '');
      const status = prior ? 'EXISTS' : cutoff <= now ? 'CUTOFF' : reason ? 'CONFLICT' : 'CREATE';
      if (status === 'CREATE') lastArrival = Date.parse(arrivalAt);
      candidates.push({ date, departureAt, arrivalAt,
        status, ...(status === 'CONFLICT' ? { reason } : {}),
        ...(prior ? { tripId: prior.id, existingEnabled: prior.enabled } : {}) });
    }
  }
  const revision = { input, ...(ticketSaleSettings().version ? { ruleVersion: ticketSaleSettings().version } : {}), route, stations: route.stationIds.map(id => stations.find(stop => stop.id === id)),
    candidates, existingVersions: trips.filter(trip => candidates.some(row => row.tripId === trip.id))
      .map(trip => [trip.id, trip.version]).sort() };
  return { routeId: route.id, previewToken: scheduleHash(revision), candidates,
    createCount: candidates.filter(item => item.status === 'CREATE').length,
    existingCount: candidates.filter(item => item.status === 'EXISTS').length,
    conflictCount: candidates.filter(item => item.status === 'CONFLICT').length,
    cutoffCount: candidates.filter(item => item.status === 'CUTOFF').length };
}
export function scheduleTrip(input: ScheduleInput, candidate: ScheduleCandidate, route: Route, id: string): Trip {
  const stopTimes = scheduleStopTimes(input, candidate.date, candidate.departureAt.slice(11, 16));
  return { id, version: 1, enabled: true, updatedAt: new Date().toISOString(), routeId: route.id,
    routePlan: captureRoute(route), departureAt: candidate.departureAt, cutoffAt: timestamp(candidate.date, candidate.departureAt.slice(11, 16), -ticketSaleSettings().cutoffMinutes),
    stopTimes, capacity: input.capacity, fareFen: route.intervalFares!.find(fare => fare.fareFen > 0)!.fareFen, vehiclePlate: input.vehiclePlate };
}
