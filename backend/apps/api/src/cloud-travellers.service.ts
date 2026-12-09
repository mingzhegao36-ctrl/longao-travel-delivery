import { prepareTraveller } from './traveller-save-values.js';
import { reserveSaveIdentity, saveAttempt, requireSaveMatch, completeSaveIdentity } from './identity-save-gate.js';
import { identityHash } from './identity-policy.js';
import { latestIdentity, publicIdentity } from './identity-verification-store.js';
import { TencentIdentityClient } from './tencent-identity-client.js';
import { BadRequestException, ConflictException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService, type SqlExecutor } from './database.service.js';
import { checkStoredOwnerLock } from './cloud-bus-owner-lock.js';
import { maskedTraveller, travellerForRemoval, type Traveller } from './travellers.service.js';
import { openTraveller, sealTraveller, travellerDocumentHash, travellerKeyConfigured } from './traveller-crypto.js';

export const cloudTravellerSchema = [
  `CREATE TABLE IF NOT EXISTS cloud_traveller_locks (appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, owner_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, self_locked BOOLEAN NOT NULL DEFAULT FALSE, PRIMARY KEY(appid,owner_id)) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_travellers (appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, owner_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, self_slot TINYINT NULL, document_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, version INT UNSIGNED NOT NULL, body TEXT NOT NULL, created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY(appid,owner_id,id), UNIQUE KEY traveller_one_self(appid,owner_id,self_slot), UNIQUE KEY traveller_one_document(appid,owner_id,document_hash)) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cloud_traveller_audit (seq BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, appid VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, owner_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, traveller_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, action VARCHAR(16) NOT NULL, version INT UNSIGNED NOT NULL, created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), INDEX traveller_audit_owner(appid,owner_id,seq)) ENGINE=InnoDB`,
];
type Row = { id: string; version: number; self_slot: number | null; body: string };
@Injectable()
export class CloudTravellersService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(TencentIdentityClient) private readonly provider: TencentIdentityClient = new TencentIdentityClient(),
  ) {}
  async initialize() {
    if (this.db.dialect !== 'mysql') throw new ServiceUnavailableException('云乘客资料需要MySQL');
    for (const sql of cloudTravellerSchema) await this.db.query(sql);
  }
  private appid() {
    const appid = process.env.WECHAT_APP_ID;
    if (process.env.TRAVELLER_STORE !== 'mysql' || this.db.dialect !== 'mysql' || !travellerKeyConfigured() || !appid || !/^[A-Za-z0-9_-]{1,64}$/.test(appid)) {
      throw new ServiceUnavailableException('云乘客资料尚未配置');
    }
    return appid;
  }
  private async locked<T>(owner: string, work: (tx: SqlExecutor, appid: string, people: Traveller[], selfLocked: boolean) => Promise<T>) {
    const appid = this.appid();
    return this.db.transaction(tx => this.withOwner(tx, appid, owner, async (_tx, _scope, people, locked) => {
      const active = await checkStoredOwnerLock(tx, appid, owner, locked);
      return work(tx, appid, people, active);
    }));
  }
  async readPeople(tx: SqlExecutor, appid: string, owner: string) {
    if (appid !== this.appid()) throw new ServiceUnavailableException('乘客应用范围不一致');
    const rows = (await tx.query<Row>(
      'SELECT id,version,self_slot,body FROM cloud_travellers WHERE appid=$1 AND owner_id=$2 ORDER BY self_slot DESC,created_at,id',
      [appid, owner],
    )).rows;
    return this.decodePeople(rows, appid, owner);
  }
  private decodePeople(rows: Row[], appid: string, owner: string) {
    return rows.map(row => {
      const person = openTraveller(row.body, JSON.stringify([appid, owner, row.id, row.version])) as Traveller;
      if (!person || person.id !== row.id || person.version !== row.version || person.isSelf !== (row.self_slot === 1)) {
        throw new ServiceUnavailableException('乘客资料暂时无法读取');
      }
      return person;
    });
  }
  async withOwner<T>(tx: SqlExecutor, appid: string, owner: string, work: (tx: SqlExecutor, appid: string, people: Traveller[], selfLocked: boolean) => Promise<T>) {
      if (appid !== this.appid()) throw new ServiceUnavailableException('乘客应用范围不一致');
      // Cloud orders acquire catalog -> owner. A locking read is essential here:
      // their earlier directory read may have established an older RR snapshot.
      await tx.query('INSERT INTO cloud_traveller_locks(appid,owner_id) VALUES($1,$2) ON DUPLICATE KEY UPDATE owner_id=owner_id', [appid, owner]);
      const lock = (await tx.query<{self_locked:number}>('SELECT self_locked FROM cloud_traveller_locks WHERE appid=$1 AND owner_id=$2 FOR UPDATE', [appid,owner])).rows[0];
      const rows = (await tx.query<Row>('SELECT id,version,self_slot,body FROM cloud_travellers WHERE appid=$1 AND owner_id=$2 ORDER BY self_slot DESC,created_at,id FOR UPDATE', [appid,owner])).rows;
      const people = this.decodePeople(rows, appid, owner);
      return work(tx, appid, people, !!lock?.self_locked);
  }
  private async defaultId(tx: SqlExecutor, appid: string, owner: string) {
    const last = (await tx.query<{ traveller_id: string; action: string }>(
      `SELECT traveller_id, action FROM cloud_traveller_audit
       WHERE appid=$1 AND owner_id=$2 AND action IN ('DEFAULT_SET','DEFAULT_CLEAR')
       ORDER BY seq DESC LIMIT 1`, [appid, owner],
    )).rows[0];
    return last?.action === 'DEFAULT_SET' ? last.traveller_id : undefined;
  }

  async list(owner: string) {
    return this.locked(owner, async (tx, appid, people, selfLocked) => {
      const defaultId = await this.defaultId(tx, appid, owner);
      return {
        travellers: await Promise.all(people.map(async person => ({
          ...maskedTraveller(person), isDefaultContact: person.id === defaultId, editable: !person.isSelf || !selfLocked,
          ...(process.env.IDENTITY_VERIFICATION_ENABLED === 'true' && person.documentType === 'CN_ID'
            ? { identityState: publicIdentity(await latestIdentity(tx, appid, owner, person)).state } : {}),
        }))),
        dataMode: 'mysql-travellers', bookingEnabled: false,
        verificationRequired: process.env.IDENTITY_VERIFICATION_ENABLED === 'true',
      };
    });
  }
  async remove(owner: string, id: string, version: unknown) {
    return this.locked(owner, async (tx, appid, people, selfLocked) => {
      const person = travellerForRemoval(people, id, version, selfLocked);
      await tx.query(
        'DELETE FROM cloud_travellers WHERE appid=$1 AND owner_id=$2 AND id=$3 AND version=$4',
        [appid, owner, id, person.version],
      );
      await tx.query(
        `INSERT INTO cloud_traveller_audit(appid, owner_id, traveller_id, action, version)
         VALUES ($1, $2, $3, 'DELETED', $4)`,
        [appid, owner, id, person.version + 1],
      );
      return { removed: true };
    });
  }

  async save(owner: string, id: string | undefined, input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('请填写乘客资料');
    }
    const data = input as Record<string, unknown>;
    if (process.env.IDENTITY_VERIFICATION_ENABLED !== 'true' || data.documentType !== 'CN_ID') {
      return this.locked(owner, async (tx, appid, people, selfLocked) => {
        const { before, person } = prepareTraveller(people, selfLocked, id, data);
        return this.persist(tx, appid, owner, person, before, data);
      });
    }
    const reserved = await this.locked(owner, async (tx, appid, people, selfLocked) => {
      const prior = await saveAttempt(tx, appid, owner, data.requestKey);
      const saved = prior && people.find(person => person.id === prior.traveller_id);
      if (saved && ['MATCHED', 'ARREARS'].includes(publicIdentity(prior).state) && saved.version === prior.traveller_version
        && (!id || (id === saved.id && data.version === saved.version - 1))) {
        const replay = prepareTraveller(people, false, saved.id, { ...data, version: saved.version }).person;
        const wasDefault = await this.defaultId(tx, appid, owner) === saved.id;
        if (identityHash(appid, owner, replay) !== prior.identity_hash
          || replay.phone !== saved.phone || replay.gender !== saved.gender
          || (data.isDefaultContact !== undefined && data.isDefaultContact !== wasDefault)) {
          throw new ConflictException('核验请求标识已用于其他资料');
        }
        return {
          replay: { ...maskedTraveller(saved), isDefaultContact: wasDefault,
            identityState: publicIdentity(prior).state },
        };
      }
      const { person } = prepareTraveller(people, selfLocked, id, data);
      if (!id && prior) person.id = prior.traveller_id;
      const attempt = await reserveSaveIdentity(tx, appid, owner, person, data, this.provider, prior);
      return { appid, person, ...attempt };
    });
    if (reserved.replay) return reserved.replay;
    if (!reserved.call) requireSaveMatch(reserved.row);
    // Commit the attempt and budget before contacting the provider. No passenger is saved yet.
    if (reserved.call) {
      const result = await this.provider.verify(reserved.person.name, reserved.person.documentNumber)
        .catch(() => ({ state: 'UNKNOWN' as const, errorCategory: 'CALL_INTERRUPTED' }));
      await this.db.transaction(tx => completeSaveIdentity(tx, reserved.appid, owner, reserved.row, result, data.bookingKey));
    }
    return this.locked(owner, async (tx, appid, people, selfLocked) => {
      const row = await saveAttempt(tx, appid, owner, reserved.row.request_key);
      requireSaveMatch(row || reserved.row);
      const { before, person } = prepareTraveller(people, selfLocked, id, data);
      if (!before) person.id = reserved.person.id;
      if (person.version !== reserved.person.version
        || identityHash(appid, owner, person) !== reserved.row.identity_hash) {
        throw new ConflictException('乘客资料已更新，请刷新后重试');
      }
      const result = await this.persist(tx, appid, owner, person, before, data);
      return { ...result, identityState: publicIdentity(row || reserved.row).state };
    });
  }

  private async persist(
    tx: SqlExecutor, appid: string, owner: string, person: Traveller,
    before: Traveller | undefined, data: Record<string, unknown>,
  ) {
    const hash = travellerDocumentHash(appid, owner, person.documentType, person.documentNumber);
    const encrypted = sealTraveller(person, JSON.stringify([appid, owner, person.id, person.version]));
    if (before) await tx.query(
      `UPDATE cloud_travellers SET document_hash=$1,version=$2,body=$3,self_slot=$4
       WHERE appid=$5 AND owner_id=$6 AND id=$7`,
      [hash, person.version, encrypted, person.isSelf ? 1 : null, appid, owner, person.id],
    );
    else await tx.query('INSERT INTO cloud_travellers(appid,owner_id,id,self_slot,document_hash,version,body) VALUES($1,$2,$3,$4,$5,$6,$7)', [appid,owner,person.id,person.isSelf?1:null,hash,person.version,encrypted]);
    await tx.query('INSERT INTO cloud_traveller_audit(appid,owner_id,traveller_id,action,version) VALUES($1,$2,$3,$4,$5)', [appid,owner,person.id,before?'UPDATED':'CREATED',person.version]);
    const wasDefault = await this.defaultId(tx, appid, owner) === person.id;
    const selected = data.isDefaultContact === undefined ? wasDefault : data.isDefaultContact === true;
    if (selected !== wasDefault) {
      await tx.query(
        `INSERT INTO cloud_traveller_audit(appid, owner_id, traveller_id, action, version)
         VALUES ($1, $2, $3, $4, $5)`,
        [appid, owner, person.id, selected ? 'DEFAULT_SET' : 'DEFAULT_CLEAR', person.version],
      );
    }
    return { ...maskedTraveller(person), isDefaultContact: selected };
  }
}
