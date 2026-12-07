import type { DatabaseService } from './database.service.js';
import { config, fail, signed } from './admin-http.js';

export async function reserveLogin(db: DatabaseService, username: string, ip: string) {
  const c = config();
  const now = Date.now();
  const buckets = [
    { kind: 'IP', key: signed('ip:' + ip), start: Math.floor(now / 60000) * 60000, max: 20 },
    { kind: 'ACCOUNT', key: signed('account:' + username), start: Math.floor(now / 900000) * 900000, max: 5 },
  ];
  for (const bucket of buckets) {
    const allowed = await db.transaction(async tx => {
      await tx.query(
        `INSERT INTO admin_login_limits(environment,appid,bucket_kind,bucket_hash,window_start_ms,failures,updated_at_ms)
         VALUES($1,$2,$3,$4,$5,1,$6) ON DUPLICATE KEY UPDATE failures=LEAST(failures+1,1000000),updated_at_ms=$6`,
        [c.environment, c.appid, bucket.kind, bucket.key, bucket.start, now],
      );
      const row = (await tx.query<{ failures: number }>(
        `SELECT failures FROM admin_login_limits WHERE environment=$1 AND appid=$2
         AND bucket_kind=$3 AND bucket_hash=$4 AND window_start_ms=$5 FOR UPDATE`,
        [c.environment, c.appid, bucket.kind, bucket.key, bucket.start],
      )).rows[0];
      return Number(row.failures) <= bucket.max;
    });
    if (!allowed) fail(429, 'RATE_LIMITED');
  }
  return async () => {
    const bucket = buckets[1];
    await db.query(
      `UPDATE admin_login_limits SET failures=GREATEST(CAST(failures AS SIGNED)-1,0)
       WHERE environment=$1 AND appid=$2 AND bucket_kind='ACCOUNT' AND bucket_hash=$3 AND window_start_ms=$4`,
      [c.environment, c.appid, bucket.key, bucket.start],
    );
  };
}
