import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Station, Route, Trip } from './catalog.service.js';
import { object, text, version } from './admin-http.js';

export function deleteCommand(input: unknown) {
  const data = object(input, ['reason', 'version']);
  const reason = text(data.reason, 1, 200);
  if (Array.from(String(data.reason)).some(c => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159))) {
    throw new BadRequestException('删除原因不能包含控制字符');
  }
  return { version: version(data.version), reason };
}

export function stationDirectory(all: Station[]) {
  const archivedStationNames = Object.fromEntries(all.filter(s => s.deleted).map(s => [s.id, s.name]));
  return { archivedStationNames, stations: all.filter(s => !s.deleted) };
}

export function guardStationEdit(data: Record<string, unknown>, before?: Station | null) {
  if (Object.hasOwn(data, 'deleted')) throw new BadRequestException('删除标志只能由删除操作设置');
  if (before?.deleted) throw new ConflictException('站点已删除');
}

export function rejectArchived(stations: Station[]) {
  if (stations.some(s => s.deleted)) throw new ConflictException('请先移除线路中的已删除站点');
}

export function planStationDelete(before: Station | undefined, version: number, routes: Route[], trips: Trip[]) {
  if (!before) throw new NotFoundException('站点不存在');
  if (before.deleted) throw new ConflictException('站点已删除');
  if (before.version !== version) throw new ConflictException('站点版本已变化，请刷新目录');
  const related = routes.filter(r => !r.deleted && (r.stationIds.includes(before.id) || r.draft?.stationIds.includes(before.id)));
  if (related.length) throw new ConflictException('站点仍被线路或草稿引用：' + related.map(r => r.name).join('、'));
  const affected = trips.filter(t => t.stopTimes?.some(stop => stop.stationId === before.id)
    || t.routePlan?.stationIds.includes(before.id));
  if (affected.length) throw new ConflictException('站点仍被历史班次引用' + (affected[0].departureAt ? '：' + affected[0].departureAt : ''));
  const live: Trip[] = [];
  const now = Date.now();
  const item: Station = { ...before, enabled: false, deleted: true, version: version + 1,
    updatedAt: new Date(now).toISOString() };
  return { affected, live, item };
}
