import { BadRequestException } from '@nestjs/common';
import type { PassengerReference } from './travellers.service.js';

export function orderField(value: unknown, label: string, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new BadRequestException(label + '格式不正确');
  }
  return value.trim();
}

export function orderObject(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('请提交有效订单信息');
  }
  return value as Record<string, unknown>;
}

export function orderPassengerRefs(value: unknown, replay = false): PassengerReference[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > (replay ? 9 : 5)) {
    throw new BadRequestException('每笔订单请选择 1 至 5 位乘客');
  }
  const references = value.map(item => {
    const passenger = orderObject(item);
    if (!Number.isSafeInteger(passenger.version) || Number(passenger.version) < 1) {
      throw new BadRequestException('乘客版本无效');
    }
    return { id: orderField(passenger.id, '乘客编号', 36), version: Number(passenger.version) };
  });
  if (new Set(references.map(item => item.id)).size !== references.length) {
    throw new BadRequestException('乘客不能重复选择');
  }
  return references;
}
