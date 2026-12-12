import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { Pool } from 'pg';
import { createPool, type Pool as MysqlPool } from 'mysql2/promise';
import { authSchema } from './database-schema.js';
import { travellerKeyConfigured } from './traveller-crypto.js';
import { staffEnvironment, staffIdentityEnabled } from './staff-permissions.js';

export type DatabaseState = 'connected' | 'not_configured' | 'unreachable' | 'schema_missing';
export interface SqlExecutor { query<T = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<{ rows: T[] }> }

// Application SQL uses $n parameters; MySQL receives bound ?, never interpolated values.
function mysqlStatement(sql: string, values: unknown[]) {
  const parameters: unknown[] = [];
  const statement = sql.replace(/\$(\d+)/g, (_, n: string) => {
    if (+n < 1 || +n > values.length) throw new Error('Invalid SQL parameter');
    parameters.push(values[+n - 1]); return '?';
  });
  return { statement, parameters };
}
function unavailable() { return new ServiceUnavailableException('账号数据库不可用或尚未初始化'); }
function safeError(error: unknown) { return error instanceof Error && 'getStatus' in error ? error : unavailable(); }

@Injectable()
export class DatabaseService implements OnModuleDestroy, SqlExecutor {
  readonly dialect: 'postgres' | 'mysql';
  private readonly pool?: Pool;
  private readonly mysql?: MysqlPool;
  constructor() {
    const url = process.env.DATABASE_URL?.trim();
    this.dialect = process.env.DATABASE_DRIVER === 'mysql' || url?.startsWith('mysql:') ? 'mysql' : 'postgres';
    try {
      if (this.dialect === 'mysql') {
        if (!url && !process.env.DB_HOST) return;
        const parsed = url ? new URL(url) : undefined;
        if (parsed && parsed.protocol !== 'mysql:') throw new Error('Wrong database protocol');
        this.mysql = createPool({
          host: parsed?.hostname || process.env.DB_HOST,
          port: Number(parsed?.port || process.env.DB_PORT || 3306),
          user: parsed ? decodeURIComponent(parsed.username) : process.env.DB_USER,
          password: parsed ? decodeURIComponent(parsed.password) : process.env.DB_PASSWORD,
          database: parsed ? decodeURIComponent(parsed.pathname.slice(1)) : process.env.DB_NAME,
          connectionLimit: 3, connectTimeout: 5000, waitForConnections: true, queueLimit: 20,
          timezone: 'Z', charset: 'utf8mb4', multipleStatements: false,
          ...(process.env.DB_SSL === 'true' ? {
            ssl: { rejectUnauthorized: true, ...(process.env.DB_SSL_CA ? { ca: process.env.DB_SSL_CA } : {}) },
          } : {}),
        });
      } else if (url) {
        if (!/^postgres(ql)?:/.test(url)) throw new Error('Wrong database protocol');
        this.pool = new Pool({
          connectionString: url, max: 3, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000, query_timeout: 5000,
        });
        this.pool.on('error', () => undefined);
      }
    } catch { throw new ServiceUnavailableException('数据库连接配置无效'); }
  }
  configured() { return !!(this.pool || this.mysql); }
  async initialize() {
    if (!this.configured()) throw unavailable();
    // Additive and idempotent only. Explicit bootstrap permission, never demo accounts.
    for (const sql of authSchema[this.dialect]) await this.query(sql);
    if (await this.state() !== 'connected') throw unavailable();
  }
  async state(): Promise<DatabaseState> {
    if (!this.configured()) return 'not_configured';
    if (process.env.TRAVELLER_STORE === 'mysql' && !travellerKeyConfigured()) return 'not_configured';
    try { await this.query('SELECT 1'); } catch { return 'unreachable'; }
    try {
      await this.query('SELECT id,appid,openid,identity,updated_at FROM auth_users LIMIT 0');
      await this.query('SELECT token_hash,user_id,role,expires_at FROM auth_sessions LIMIT 0');
      if (staffIdentityEnabled()) {
        if (this.dialect !== 'mysql') return 'not_configured';
        staffEnvironment(process.env.WECHAT_APP_ID || '');
        await this.query('SELECT appid,id,owner_id,state,version,body FROM cloud_support_tickets LIMIT 0');
        await this.query('SELECT appid,actor_id,request_key,payload_hash,ticket_id FROM cloud_support_requests LIMIT 0');
        await this.query('SELECT appid,version,body FROM mini_home_settings LIMIT 0');
        await this.query(
          'SELECT appid,phone_hash,code_hash,carrier_account,merchant_id,issued_by,expires_ms,claimed_by,claimed_ms'
          + ' FROM driver_carrier_invitations LIMIT 0',
        );
        await this.query('SELECT staff_id,status,auth_version,permissions_version FROM admin_staff_members LIMIT 0');
        await this.query('SELECT staff_id,provider_subject_id,status FROM admin_staff_identity_links LIMIT 0');
        await this.query('SELECT staff_id,permission_code,scope_kind,scope_id,active FROM admin_staff_grants LIMIT 0');
        await this.query('SELECT staff_id,token_hash,auth_version,permissions_version,revoked_at_ms FROM admin_web_sessions LIMIT 0');
        await this.query('SELECT canonical_actor_id,payload_hash,result FROM admin_operation_results LIMIT 0');
        await this.query('SELECT actor_id,action,before_version,after_version FROM admin_audit_events LIMIT 0');
        if (process.env.ADMIN_AUTH_ENABLED === 'true') {
          await this.query('SELECT staff_id,password_hash,salt,credential_version FROM admin_staff_credentials LIMIT 0');
          await this.query('SELECT bucket_hash,window_start_ms,failures FROM admin_login_limits LIMIT 0');
          await this.query('SELECT channel_id,staff_id,status,proof_digest FROM admin_recovery_channels LIMIT 0');
          await this.query('SELECT request_id,staff_id,state,expected_auth_version FROM admin_recovery_requests LIMIT 0');
          await this.query('SELECT request_id,approver_staff_id,decision FROM admin_recovery_approvals LIMIT 0');
          await this.query('SELECT challenge_id,token_hash,state,expires_at_ms FROM admin_auth_challenges LIMIT 0');
        }
      }
      if (process.env.CATALOG_STORE === 'mysql') {
        if (this.dialect !== 'mysql') return 'schema_missing';
        await this.query('SELECT appid FROM catalog_locks LIMIT 0');
        await this.query('SELECT appid,kind,id,body FROM cloud_catalog_items LIMIT 0');
        await this.query('SELECT appid,id,trip_id,actor_id,request_key,input_hash,created_ms,body FROM cloud_trip_change_plans LIMIT 0');
        await this.query('SELECT appid,id,trip_id,body FROM cloud_trip_change_workflows LIMIT 0');
        await this.query('SELECT appid,actor_id,kind,item_id,before_json,after_json,created_at FROM cloud_catalog_audit LIMIT 0');
      }
      if (process.env.TRAVELLER_STORE === 'mysql') {
        if (this.dialect !== 'mysql') return 'schema_missing';
        await this.query('SELECT appid,owner_id,self_locked FROM cloud_traveller_locks LIMIT 0');
        await this.query('SELECT appid,owner_id,id,self_slot,document_hash,version,body FROM cloud_travellers LIMIT 0');
        await this.query('SELECT appid,owner_id,traveller_id,action,version FROM cloud_traveller_audit LIMIT 0');
      }
      if (process.env.BUS_ORDER_STORE === 'mysql') {
        if (this.dialect !== 'mysql' || process.env.CATALOG_STORE !== 'mysql'
          || process.env.TRAVELLER_STORE !== 'mysql' || !travellerKeyConfigured()) return 'not_configured';
        await this.query(
          'SELECT appid,id,owner_id,trip_id,request_key,payload_hash,state,deadline_ms,created_ms,body'
          + ' FROM cloud_bus_orders LIMIT 0',
        );
        await this.query('SELECT appid,order_id,trip_id,from_id,to_id,seats,state FROM cloud_bus_reservations LIMIT 0');
        await this.query('SELECT appid,order_id,actor_id,action FROM cloud_bus_events LIMIT 0');
      }
      if (process.env.IDENTITY_VERIFICATION_ENABLED === 'true') {
        if (this.dialect !== 'mysql' || process.env.TRAVELLER_STORE !== 'mysql') return 'not_configured';
        await this.query('SELECT appid,owner_id,request_key,identity_hash,state FROM cloud_identity_verifications LIMIT 0');
        await this.query('SELECT appid,budget_day,reserved_calls FROM cloud_identity_budgets LIMIT 0');
      }
      if(process.env.WECHAT_SUBSCRIPTIONS_ENABLED==='true'){
        if(this.dialect!=='mysql')return 'not_configured';
        await this.query('SELECT appid,owner_id,request_id,kind,result,consumed_by,expires_ms FROM cloud_subscription_consents LIMIT 0');
        await this.query('SELECT appid,id,owner_id,kind,event_id,state,body,error_code FROM cloud_subscription_outbox LIMIT 0');
      }
      if (process.env.BUS_PARTNERS_ENABLED === 'true') {
        if (this.dialect !== 'mysql' || process.env.BUS_ORDER_STORE !== 'mysql') return 'not_configured';
        await this.query('SELECT appid,id,scene,active,rule_kind,rule_value,version,last_scan_ms FROM bus_partners LIMIT 0');
        await this.query('SELECT appid,order_id,partner_id,rule_kind,rule_value FROM bus_partner_orders LIMIT 0');
        await this.query(
          `SELECT appid,order_id,ticket_id,ticket_state,paid_fen,commission_fen,original_paid_fen,
           original_commission_fen,settled_fen,recovered_fen,version FROM bus_partner_tickets LIMIT 0`,
        );
      }
      if (process.env.CLOUD_TICKETING_ENABLED === 'true') {
        if (this.dialect !== 'mysql' || process.env.BUS_ORDER_STORE !== 'mysql') return 'not_configured';
        await this.query('SELECT appid,order_id,trade_no,state,body FROM cloud_bus_payments LIMIT 0');
        await this.query('SELECT appid,id,order_id,passenger_id,state,token_hash,body FROM cloud_bus_tickets LIMIT 0');
        await this.query('SELECT appid,id,order_id,owner_id,request_key,payload_hash,state,version,body FROM cloud_bus_refunds LIMIT 0');
        await this.query('SELECT appid,event_id,payload_hash,order_id,event_type,processed_ms FROM cloud_pay_notifications LIMIT 0');
      }
      if (process.env.CLOUD_BUS_AFTERSALES_ENABLED === 'true') {
        if (this.dialect !== 'mysql' || process.env.CLOUD_TICKETING_ENABLED !== 'true') return 'not_configured';
        await this.query('SELECT appid,id,source_order_id,target_order_id,refund_id,body FROM cloud_bus_rebookings LIMIT 0');
        await this.query('SELECT appid,id,trip_id,actor_id,body FROM cloud_bus_incidents LIMIT 0');
        await this.query('SELECT appid,id,order_id,incident_id,state,version,body FROM cloud_bus_care LIMIT 0');
      }
      if (process.env.CLOUD_CHECKIN_ENABLED === 'true') {
        if (this.dialect !== 'mysql' || process.env.CLOUD_TICKETING_ENABLED !== 'true') return 'not_configured';
        await this.query(
          'SELECT appid,trip_id,version,driver_id,merchant_id,trip_version,route_version,body'
          + ' FROM cloud_checkin_plans LIMIT 0',
        );
        await this.query('SELECT appid,trip_id,user_id,role,version,enabled,plan_version,body FROM cloud_checkin_grants LIMIT 0');
        await this.query(
          'SELECT appid,ticket_id,trip_id,order_id,station_id,actor_id,role,request_key,payload_hash,body'
          + ' FROM cloud_checkins LIMIT 0',
        );
        await this.query('SELECT appid,trip_id,actor_id,kind,before_json,after_json,created_at FROM cloud_checkin_events LIMIT 0');
      }
      return 'connected';
    } catch { return 'schema_missing'; }
  }
  async query<T = Record<string, unknown>>(sql: string, values: unknown[] = []): Promise<{ rows: T[] }> {
    try {
      if (this.pool) { const result = await this.pool.query(sql, values); return { rows: result.rows as T[] }; }
      if (this.mysql) {
        const { statement, parameters } = mysqlStatement(sql, values);
        const [rows] = await this.mysql.query({ sql: statement, timeout: 5000 }, parameters);
        return { rows: Array.isArray(rows) ? rows as T[] : [] };
      }
      throw unavailable();
    } catch { throw unavailable(); }
  }
  async transaction<T>(operation: (tx: SqlExecutor) => Promise<T>, readOnlySnapshot = false): Promise<T> {
    if (readOnlySnapshot && !this.mysql) throw unavailable();
    if (this.mysql) {
      const connection = await this.mysql.getConnection().catch(() => { throw unavailable(); });
      try {
        if (readOnlySnapshot) {
          await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
          await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
        } else {
          await connection.beginTransaction();
        }
        const result = await operation({ query: async <R>(sql: string, values: unknown[] = []) => {
          try {
            const { statement, parameters } = mysqlStatement(sql, values);
            const [rows] = await connection.query({ sql: statement, timeout: 5000 }, parameters);
            return { rows: Array.isArray(rows) ? rows as R[] : [] };
          }
          catch { throw unavailable(); }
        } });
        await connection.commit(); return result;
      } catch (error) { await connection.rollback().catch(() => undefined); throw safeError(error); }
      finally { connection.release(); }
    }
    if (!this.pool) throw unavailable();
    const connection = await this.pool.connect().catch(() => { throw unavailable(); });
    try {
      await connection.query('BEGIN');
      const result = await operation({ query: async <R>(sql: string, values: unknown[] = []) => {
        try { return { rows: (await connection.query(sql, values)).rows as R[] }; } catch { throw unavailable(); }
      } });
      await connection.query('COMMIT'); return result;
    } catch (error) { await connection.query('ROLLBACK').catch(() => undefined); throw safeError(error); }
    finally { connection.release(); }
  }
  async onModuleDestroy() { await this.pool?.end(); await this.mysql?.end(); }
}
