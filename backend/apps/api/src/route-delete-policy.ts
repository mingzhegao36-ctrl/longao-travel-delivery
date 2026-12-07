import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Route, Trip } from './catalog.service.js';

export function routeDirectory(all: Route[]) {
  return {
    routes: all.filter(route => !route.deleted),
    archivedRouteNames: Object.fromEntries(all.filter(route => route.deleted).map(route => [route.id, route.name])),
  };
}

export function guardRouteEdit(data: Record<string, unknown>, before?: Route | null) {
  if (Object.hasOwn(data, 'deleted')) throw new BadRequestException('删除标志只能由删除操作设置');
  if (before?.deleted) throw new ConflictException('线路已删除');
}

export function planRouteDelete(before: Route | undefined, version: number, trips: Trip[]) {
  if (!before) throw new NotFoundException('线路不存在');
  if (before.deleted) throw new ConflictException('线路已删除');
  if (before.version !== version) throw new ConflictException('线路版本已变化，请刷新目录');
  if (before.enabled) throw new ConflictException('线路仍处于启用状态，请先停用后再删除');
  const now = Date.now();
  const hasActiveTrip = trips.some(trip => trip.routeId === before.id && trip.enabled && !trip.suspension
    && !(Date.parse(trip.stopTimes?.at(-1)?.arrivalAt ?? '') < now));
  if (hasActiveTrip) throw new ConflictException('线路仍有未结束的有效班次，请先停售或处理班次');
  return { ...before, enabled: false, deleted: true, version: version + 1, updatedAt: new Date(now).toISOString() };
}
