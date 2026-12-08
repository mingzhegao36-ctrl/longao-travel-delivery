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
  if (before.enabled && !before.hiddenFromPublic) throw new ConflictException('线路仍处于启用状态，请先停用后再删除');
  const now = Date.now();
  if (trips.some(trip => trip.routeId === before.id)) {
    throw new ConflictException('线路有关联班次，须保留历史记录');
  }
  return { ...before, enabled: false, deleted: true, version: version + 1, updatedAt: new Date(now).toISOString() };
}
