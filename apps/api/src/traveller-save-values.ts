import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  bindingMatch, normalizePassenger, normalizePassportDetails, profileContact, type Traveller,
} from './travellers.service.js';

export function prepareTraveller(
  people: Traveller[], selfLocked: boolean, id: string | undefined, data: Record<string, unknown>,
) {
  const binding = !id && bindingMatch(people, data, selfLocked);
  const before = id ? people.find(p => p.id === id) : binding || undefined;
  if (id && !before) throw new NotFoundException('乘客不存在或无权访问');
  if (before && !binding && data.version !== before.version) throw new ConflictException('资料已更新，请刷新后重试');
  if (before?.isSelf && selfLocked) throw new ConflictException('存在未完成订单，本人资料暂不可修改，请联系客服');
  if (typeof data.isSelf !== 'boolean') throw new BadRequestException('请选择本人或同行乘客');
  if (before && !binding && data.isSelf !== before.isSelf) throw new BadRequestException('已保存资料的本人身份不可切换');
  if (!before && data.isSelf && people.some(p => p.isSelf)) throw new ConflictException('本人资料已绑定，请编辑原记录');
  const normalized = normalizePassenger(data, before);
  if (people.some(p => p.id !== before?.id && p.documentType === normalized.documentType && p.documentNumber === normalized.documentNumber)) throw new ConflictException('该证件已保存，请使用已有乘客');
  const person: Traveller = {
    ...normalized, ...normalizePassportDetails(data, normalized, before), ...profileContact(data, before),
    id: before?.id || randomUUID(), version: (before?.version || 0) + 1, isSelf: data.isSelf,
  };
  return { before, person };
}
