import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { config } from './admin-http.js';
import { currentOwnerId } from './admin-hierarchy.js';
import { verifyIssuer } from './admin-invitation.js';
import { cancelOpen, locks } from './admin-recovery-store.js';
import { DatabaseService } from './database.service.js';
import { webAdminCredentialName, webAdminGrantId, webAdminIssuer, webAdminUsername } from './web-admin-access.js';

// Only the hosting control plane supplies the initial verifier. No public setup route.
export async function provisionWebAdmin(db: DatabaseService, value: string) {
  const c = config();
  const [version, environment, appid, username, salt, hash, ...extra] = value.split('|');
  if (version !== 'web-admin-v1' || environment !== c.environment || appid !== c.appid
    || username !== webAdminUsername || extra.length || !/^[a-f0-9]{64}$/.test(salt || '')
    || !/^[a-f0-9]{64}$/.test(hash || '')) throw new Error('Invalid Web admin configuration');
  return db.transaction(async tx => {
    await locks(tx);
    const args = [c.environment, c.appid];
    const member = (await tx.query<{ staff_id: string; status: string; verified: number; has_password: number }>(
      `SELECT m.staff_id,m.status,m.person_verified_at_ms IS NOT NULL AS verified,
         c.password_hash IS NOT NULL AS has_password FROM admin_staff_members m
       JOIN admin_staff_credentials c USING(environment,appid,staff_id)
       WHERE m.environment=$1 AND m.appid=$2 AND c.username=$3 AND m.employee_code=$3
         AND m.created_by='migration.first-staff-invite' AND m.management_mode='STAFF_MANAGED' FOR UPDATE`,
      [...args, webAdminCredentialName],
    )).rows[0];
    if (!member || member.status === 'DISABLED') throw new Error('Admin account unavailable');
    const id = member.staff_id;
    const grant = (await tx.query<{ staff_id: string; granted_by: string; permission_code: string }>(
      'SELECT staff_id,granted_by,permission_code FROM admin_staff_grants WHERE environment=$1 AND appid=$2 AND grant_id=$3 FOR UPDATE',
      [...args, webAdminGrantId],
    )).rows[0];
    if (grant) {
      if (grant.staff_id !== id || grant.granted_by !== webAdminIssuer || grant.permission_code !== 'admin.web.login') {
        throw new Error('Existing grant conflicts');
      }
      return 'ALREADY_CONFIGURED';
    }
    const now = Date.now();
    if (member.status === 'INVITED') {
      await verifyIssuer(tx, id, 'owner.bootstrap');
      await tx.query(
        `UPDATE admin_staff_credentials SET password_hash=$4,salt=$5,
           password_changed_at_ms=$6,credential_version=credential_version+1
         WHERE environment=$1 AND appid=$2 AND staff_id=$3`,
        [...args, id, Buffer.from(hash, 'hex'), Buffer.from(salt, 'hex'), now],
      );
    } else if (member.status !== 'ACTIVE' || !member.verified || !member.has_password
      || await currentOwnerId(tx, c.appid, true) !== id) {
      throw new Error('Existing account cannot migrate');
    }
    await cancelOpen(tx, id);
    await tx.query(
      `UPDATE admin_staff_members SET status='ACTIVE',display_name='管理员',
         person_verified_at_ms=COALESCE(person_verified_at_ms,$4),updated_at_ms=$4,
         auth_version=auth_version+1,permissions_version=permissions_version+1
       WHERE environment=$1 AND appid=$2 AND staff_id=$3`, [...args, id, now],
    );
    await tx.query(
      `UPDATE admin_web_sessions SET revoked_at_ms=$4
       WHERE environment=$1 AND appid=$2 AND staff_id=$3 AND revoked_at_ms IS NULL`, [...args, id, now],
    );
    await tx.query(
      `INSERT INTO admin_staff_grants(environment,appid,grant_id,staff_id,role,permission_code,
         scope_kind,scope_id,active,granted_by,granted_at_ms)
       VALUES($1,$2,$3,$4,'ADMIN','admin.web.login','PLATFORM','*',1,$5,$6)`,
      [...args, webAdminGrantId, id, webAdminIssuer, now],
    );
    await tx.query(
      `INSERT INTO admin_audit_events(environment,appid,event_id,actor_id,auth_source,action,
         target_id,reason,redacted_detail,created_at_ms)
       VALUES($1,$2,$3,$4,'MIGRATION','auth.web-admin.configure',$5,'部署配置单管理员','{}',$6)`,
      [...args, randomUUID(), webAdminIssuer, id, now],
    );
    return 'CONFIGURED';
  });
}

@Injectable()
export class WebAdminProvisioning implements OnApplicationBootstrap {
  private readonly logger = new Logger(WebAdminProvisioning.name);
  constructor(private readonly db: DatabaseService) {}

  async onApplicationBootstrap() {
    const value = process.env.ADMIN_WEB_INITIAL_CREDENTIAL;
    if (!value) return;
    try {
      this.logger.log(await provisionWebAdmin(this.db, value));
    } catch {
      this.logger.error('WEB_ADMIN_CONFIGURATION_FAILED');
    }
  }
}
