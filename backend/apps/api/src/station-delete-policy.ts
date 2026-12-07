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
  const related = routes.filter(r => !r.deleted && r.stationIds.includes(before.id));
  const online = related.filter(r => r.enabled && !r.hiddenFromPublic);
  if (online.length) throw new ConflictException('站点仍被在线线路引用：' + online.map(r => r.name).join('、'));
  const ids = new Set(related.map(r => r.id));
  const affected = trips.filter(t => ids.has(t.routeId) || t.stopTimes?.some(s => s.stationId === before.id));
  const now = Date.now();
  const live = affected.filter(t => !(Date.parse(t.stopTimes?.at(-1)?.arrivalAt ?? '') < now));
  const scheduled = live.filter(t => t.enabled && !t.suspension);
  if (scheduled.length) {
    const names = scheduled.map(t => routes.find(r => r.id === t.routeId)?.name ?? t.routeId);
    throw new ConflictException('站点仍有未结束的有效班次：' + [...new Set(names)].join('、'));
  }
  const item: Station = { ...before, enabled: false, deleted: true, version: version + 1,
    updatedAt: new Date(now).toISOString() };
  return { affected, live, item };
}
