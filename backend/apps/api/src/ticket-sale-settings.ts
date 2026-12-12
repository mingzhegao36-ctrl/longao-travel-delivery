import { AsyncLocalStorage } from 'node:async_hooks';
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';

function setting(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new ServiceUnavailableException('票务规则配置无效，请联系管理员');
  }
  return value;
}

export interface SaleSettings {
  presaleDays: number;
  cutoffMinutes: number;
  batchLimit: number;
  version: number;
}

const limits = {
  presaleDays: [1, 366],
  cutoffMinutes: [0, 1440],
  batchLimit: [1, 1000],
} as const;

export function validatedSettings(input: unknown, stored = false): SaleSettings {
  if (!input || typeof input !== 'object') throw new BadRequestException('请填写票务规则');
  const candidate = input as SaleSettings;
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    const [min, max] = limits[key];
    if (!Number.isInteger(candidate[key]) || candidate[key] < min || candidate[key] > max) {
      throw new BadRequestException('预售天数、停售分钟数或排班上限超出可用范围');
    }
  }
  if (!Number.isSafeInteger(candidate.version) || candidate.version < 0) {
    throw new BadRequestException('请刷新票务规则后保存');
  }
  const { presaleDays, cutoffMinutes, batchLimit, version } = candidate;
  if (!stored && presaleDays > 21) throw new BadRequestException('预售窗口最多为 21 天');
  return { presaleDays: Math.min(21, presaleDays), cutoffMinutes, batchLimit, version };
}

const snapshot = new AsyncLocalStorage<SaleSettings>();

export function withSaleSettings<T>(settings: SaleSettings, work: () => T): T {
  return snapshot.run(settings, work);
}

export function ticketSaleSettings(): SaleSettings {
  const stored = snapshot.getStore();
  if (stored) return stored;
  return {
    version: 0,
    presaleDays: Math.min(21, setting('BUS_PRESALE_DAYS', 21, ...limits.presaleDays)),
    batchLimit: setting('BUS_SCHEDULE_BATCH_LIMIT', 126, ...limits.batchLimit),
    cutoffMinutes: setting('BUS_SALE_CUTOFF_MINUTES', 5, ...limits.cutoffMinutes),
  };
}

export function presaleEnd(now = Date.now()) {
  return now + (ticketSaleSettings().presaleDays - 1) * 86400000;
}

export function cutoffBeforeDeparture() {
  return ticketSaleSettings().cutoffMinutes * 60000;
}
