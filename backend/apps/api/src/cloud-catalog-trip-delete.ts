import { ConflictException, NotFoundException } from '@nestjs/common';
import type { SqlExecutor } from './database.service.js';
import type { CatalogRow } from './catalog-operation-policy.js';
import type { Trip } from './catalog.service.js';
import { assertTripHasNoTicketingHistory } from './cloud-ticketing-read-port.js';
import { assertTripHasNoDispatchHistory } from './checkin-schedule-read-port.js';
import { requireNoTripReferences } from './trip-reference-storage.js';

export interface TripDeletionReceipt {
  id: string;
  version: number;
  deleted: true;
}

export async function removeCatalogTrip(tx: SqlExecutor, appid: string, rows: CatalogRow[],
  id: string, version: number, actor: string): Promise<TripDeletionReceipt> {
  const trip = rows.find(row => row.kind === 'trips' && row.body.id === id)?.body as Trip | undefined;
  if (!trip) throw new NotFoundException('班次不存在或已删除');
  if (trip.version !== version) throw new ConflictException('班次已变化，请刷新后重试');
  if (trip.suspension) throw new ConflictException('该班次已有正式停运记录，不能永久删除');
  await assertTripHasNoTicketingHistory(tx, appid, id);
  await assertTripHasNoDispatchHistory(tx, appid, id);
  await requireNoTripReferences(tx, appid, id, [
    { table: 'cloud_trip_change_plans', reason: '该班次已有调整方案，不能永久删除' },
    { table: 'cloud_trip_change_workflows', reason: '该班次已有调整审批记录，不能永久删除' },
  ]);
  const receipt: TripDeletionReceipt = { id, version: version + 1, deleted: true };
  await tx.query("DELETE FROM cloud_catalog_items WHERE appid=$1 AND kind='trips' AND id=$2", [appid, id]);
  await tx.query(
    "INSERT INTO cloud_catalog_audit(appid,actor_id,kind,item_id,before_json,after_json) VALUES($1,$2,'trips',$3,$4,$5)",
    [appid, actor, id, JSON.stringify(trip), JSON.stringify(receipt)],
  );
  return receipt;
}
