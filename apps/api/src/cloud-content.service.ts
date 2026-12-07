import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CloudCatalogService } from './cloud-catalog.service.js';
import { DatabaseService } from './database.service.js';
import { config, fail, object, sha, text, uuid, type AdminRequest } from './admin-http.js';
import { audit, session } from './admin-session.js';
import { requireBusiness } from './admin-business-policy.js';

export interface PublishedContent {
  id: string;
  title: string;
  body: string;
  published: boolean;
  version: number;
  updatedAt: string;
}
const decode = (value: PublishedContent | string) => typeof value === 'string' ? JSON.parse(value) as PublishedContent : value;
@Injectable()
export class CloudContentService {
  constructor(private readonly db: DatabaseService, private readonly catalog: CloudCatalogService) {}

  async list(publishedOnly = true) {
    const appid = process.env.WECHAT_APP_ID || '';
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(appid)) fail(503, 'DEPENDENCY_UNAVAILABLE');
    const rows = (await this.db.query<{ body: PublishedContent | string }>(
      `SELECT body FROM cloud_catalog_items WHERE appid=$1 AND kind='content'
       ${publishedOnly ? "AND JSON_EXTRACT(body,'$.published')=true" : ''} ORDER BY id`, [appid],
    )).rows;
    return { content: rows.map(row => decode(row.body)), notice: '经营说明由运营维护；正式法律条款须审核后发布' };
  }

  async save(req: AdminRequest, value: unknown) {
    const data = object(value, ['title', 'body', 'published', 'version', 'requestKey'], ['id']);
    const title = text(data.title, 1, 100);
    if (typeof data.body !== 'string' || !data.body.trim() || data.body.length > 5000
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(data.body)) fail(400, 'INVALID_REQUEST');
    const body = data.body.trim();
    if (typeof data.published !== 'boolean' || !Number.isSafeInteger(data.version) || Number(data.version) < 0) fail(400, 'INVALID_REQUEST');
    const published = data.published;
    const id = data.id ? uuid(data.id) : undefined;
    const requestKey = text(data.requestKey, 16, 64);
    if (!/^[A-Za-z0-9_-]+$/.test(requestKey)) fail(400, 'INVALID_REQUEST');
    requireBusiness((await session(this.db, req, true)).principal, ['admin.content.publish']);
    return this.catalog.snapshot(async (tx, appid) => {
      const p = (await session(tx, req, true, true, true)).principal;
      requireBusiness(p, ['admin.content.publish']);
      const keys = [config().environment, appid, p.staff!.staffId, 'content.save', id || 'new', requestKey];
      const hash = sha(JSON.stringify({ id, title, body, version: data.version, published: data.published }));
      const prior = (await tx.query<{ payload_hash: string; result: PublishedContent | string }>(
        `SELECT payload_hash,result FROM admin_operation_results WHERE environment=$1 AND appid=$2
         AND canonical_actor_id=$3 AND action=$4 AND target_id=$5 AND request_key=$6`, keys,
      )).rows[0];
      if (prior) {
        if (prior.payload_hash !== hash) fail(409, 'IDEMPOTENCY_MISMATCH');
        return decode(prior.result);
      }
      const row = id && (await tx.query<{ body: PublishedContent | string }>(
        "SELECT body FROM cloud_catalog_items WHERE appid=$1 AND kind='content' AND id=$2", [appid, id],
      )).rows[0];
      const before = row ? decode(row.body) : undefined;
      if (id && !before) fail(404, 'RESOURCE_NOT_FOUND');
      if (data.version !== (before?.version || 0)) fail(409, 'VERSION_CONFLICT');
      const after: PublishedContent = { id: id || randomUUID(), title, body, published,
        version: Number(data.version) + 1, updatedAt: new Date().toISOString() };
      await tx.query(`INSERT INTO cloud_catalog_items(appid,kind,id,body) VALUES($1,'content',$2,$3)
        ON DUPLICATE KEY UPDATE body=$3`, [appid, after.id, JSON.stringify(after)]);
      await tx.query(`INSERT INTO cloud_catalog_audit(appid,actor_id,kind,item_id,before_json,after_json)
        VALUES($1,$2,'content',$3,$4,$5)`, [appid, p.staff!.staffId, after.id, before ? JSON.stringify(before) : null, JSON.stringify(after)]);
      await audit(tx, p, 'content.save', after.id, after.published ? '发布运营内容' : '保存未发布内容', before?.version || 0, after.version);
      await tx.query(`INSERT INTO admin_operation_results(environment,appid,canonical_actor_id,action,target_id,request_key,
        operation_id,payload_hash,state,response_code,result,created_at_ms,updated_at_ms)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'SUCCEEDED',201,$9,$10,$10)`,
      [...keys, randomUUID(), hash, JSON.stringify(after), Date.now()]);
      return after;
    });
  }
}
