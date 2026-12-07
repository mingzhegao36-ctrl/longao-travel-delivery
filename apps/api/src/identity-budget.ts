import { HttpException } from '@nestjs/common';
import type { SqlExecutor } from './database.service.js';
import { identityLimits } from './identity-policy.js';

export async function reserveIdentityBudget(
  tx: SqlExecutor, appid: string, owner: string, day: string, now: number,
  limits: ReturnType<typeof identityLimits>,
) {
  const daily = (await tx.query<{ count: number }>(
    `SELECT COUNT(*) AS count FROM cloud_identity_verifications
     WHERE appid=$1 AND owner_id=$2 AND budget_day=$3
         AND (error_category IS NULL OR error_category <> 'SAVE_CACHE')`, [appid, owner, day],
  )).rows[0];
  const last = (await tx.query<{ started_ms: number }>(
    `SELECT started_ms FROM cloud_identity_verifications
     WHERE appid=$1 AND owner_id=$2
         AND (error_category IS NULL OR error_category <> 'SAVE_CACHE') ORDER BY started_ms DESC LIMIT 1`, [appid, owner],
  )).rows[0];
  if (Number(daily?.count || 0) >= limits.ownerDaily) throw new HttpException('今日核验次数已达上限', 429);
  if (last && now - Number(last.started_ms) < limits.cooldownMs) {
    throw new HttpException('核验操作过于频繁，请稍后重试', 429);
  }
  await tx.query(
    `INSERT INTO cloud_identity_budgets(appid,budget_day,reserved_calls) VALUES($1,$2,0)
     ON DUPLICATE KEY UPDATE reserved_calls=reserved_calls`, [appid, day],
  );
  const budget = (await tx.query<{ reserved_calls: number }>(
    'SELECT reserved_calls FROM cloud_identity_budgets WHERE appid=$1 AND budget_day=$2 FOR UPDATE', [appid, day],
  )).rows[0];
  if (!budget || Number(budget.reserved_calls) >= limits.appDaily) {
    throw new HttpException('今日核验服务额度已用完，请联系客服', 429);
  }
  await tx.query(
    'UPDATE cloud_identity_budgets SET reserved_calls=reserved_calls+1 WHERE appid=$1 AND budget_day=$2', [appid, day],
  );
}

