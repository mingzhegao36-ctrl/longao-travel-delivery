import { cutoffBeforeDeparture, presaleEnd } from './ticket-sale-settings.js';
import { BadRequestException } from '@nestjs/common';
export interface StopTime { stationId: string; arrivalAt: string; departureAt: string }
export interface IntervalFare { fromId: string; toId: string; fareFen: number }
export const businessDate = (n: number) => new Date(n + 28800000).toISOString().slice(0, 10);
export function validTime(s: unknown): s is string {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+08:00$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(Date.parse(s)+28800000).toISOString().slice(0,19) === s.slice(0,19);
}
export function validateSchedule(ids: string[], times: StopTime[]) {
  if (!Array.isArray(times) || times.length !== ids.length || times.some((s,i) => !s || s.stationId !== ids[i] || !validTime(s.arrivalAt) || !validTime(s.departureAt) || s.arrivalAt > s.departureAt || (i > 0 && times[i-1].departureAt >= s.arrivalAt))) throw new BadRequestException('逐站时刻须覆盖线路站序，到站不晚于发车，下一站到达须晚于上一站发车');
}
export function validateFares(ids: string[], fares: IntervalFare[], legacyRead = false) {
  const seen = new Set<string>();
  if (!Array.isArray(fares) || fares.length > ids.length*(ids.length-1)/2) throw new BadRequestException('区间价格格式错误');
  for (const f of fares) {
    if (!f || ids.indexOf(f.fromId)<0 || ids.indexOf(f.toId)<=ids.indexOf(f.fromId) || !Number.isSafeInteger(f.fareFen) || f.fareFen < (legacyRead ? 0 : 1) || f.fareFen>10000000 || seen.has(f.fromId+':'+f.toId)) throw new BadRequestException('区间须正向且不重复，价格须为有效整数分');
    seen.add(f.fromId+':'+f.toId);
  }
}
export function sale(ids: string[], times: StopTime[] | undefined, fares: IntervalFare[] | undefined, from: string, to: string, now = Date.now()) {
  if (!times || !fares) return null;
  try { validateSchedule(ids,times); validateFares(ids,fares,true); } catch { return null; }
  const start = times.find(s=>s.stationId===from), end = times.find(s=>s.stationId===to), fare=fares.find(f=>f.fromId===from && f.toId===to);
  if (!start || !end || !fare || fare.fareFen <= 0) return null;
  const date=start.departureAt.slice(0,10), cutoff=Date.parse(start.departureAt)-cutoffBeforeDeparture();
  if(date<businessDate(now) || date>businessDate(presaleEnd(now)) || now>=cutoff)return null;
  return {boardingDate: date, departureAt:start.departureAt, arrivalAt:end.arrivalAt, cutoffAt:new Date(cutoff+28800000).toISOString().slice(0,19)+'+08:00', fareFen:fare.fareFen};
}
