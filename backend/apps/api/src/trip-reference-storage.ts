import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import type { SqlExecutor } from './database.service.js';

interface TripReference {
  table: string;
  reason: string;
  required?: boolean;
}

// Source tables are constants supplied by each owning domain. A disabled module can still hold history.
export async function requireNoTripReferences(tx: SqlExecutor, appid: string, tripId: string,
  sources: readonly TripReference[]) {
  const names = sources.map(source => source.table);
  const slots = names.map((_, index) => '$' + (index + 1)).join(',');
  const tables = await tx.query<{ name: string }>(
    `SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (${slots})`,
    names,
  );
  const installed = new Set(tables.rows.map(row => row.name));
  for (const source of sources) {
    if (!installed.has(source.table)) {
      if (source.required) throw new ServiceUnavailableException('班次关联数据尚未就绪，请稍后重试');
      continue;
    }
    const reference = await tx.query(
      `SELECT 1 FROM ${source.table} WHERE appid=$1 AND trip_id=$2 LIMIT 1`, [appid, tripId],
    );
    if (reference.rows.length) throw new ConflictException(source.reason);
  }
}
