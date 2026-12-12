import { Body, Controller, Get, Header, Post, Query, Req, UseFilters } from '@nestjs/common';
import { paymentNumbers } from './cloud-order-numbers.js';
import { randomUUID } from 'node:crypto';
import { DatabaseService, type SqlExecutor } from './database.service.js';
import { AdminBusinessErrors } from './admin-business-errors.js';
import { audit, session } from './admin-session.js';
import { config, fail, object, sha, text, type AdminRequest } from './admin-http.js';
import { createPartner, partnerAccess, resolvePartner, updatePartner } from './bus-partners.js';
import { ledger, register } from './bus-partner-ledger.js';
import { WechatOpenApi } from './wechat-openapi.js';

@Controller('admin/partners')
@UseFilters(AdminBusinessErrors)
export class AdminPartnersController {
  private client?: WechatOpenApi;
  constructor(private readonly db: DatabaseService) {}

  private async actor(req: AdminRequest, write = false, tx?: SqlExecutor) {
    const p = (await session(tx || this.db, req, write, !!tx, !!tx)).principal;
    if (!partnerAccess(p)) fail(403, 'PERMISSION_DENIED');
    return p;
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Req() req: AdminRequest, @Query('partner') partner = '', @Query('page') page = '1',
    @Query('status') status = '', @Query('orderNo') orderNo = '') {
    await this.actor(req);
    const data = await this.db.transaction(tx => ledger(tx, config().appid, partner, Number(page), status, orderNo), true);
    const receipts = await paymentNumbers(this.db, config().appid, data.orders.map(o => o.order_id));
    await this.actor(req);
    return {
      ...data,
      orders: data.orders.map(o => ({ ...o, transactionId: receipts.get(o.order_id) })),
    };
  }

  @Post('code')
  @Header('Cache-Control', 'no-store')
  async code(@Req() req: AdminRequest, @Body() body: unknown) {
    await this.actor(req, true);
    const { scene, id } = object(body, ['scene', 'id']);
    const appid = config().appid;
    const partner = await resolvePartner(this.db, appid, scene);
    if (!partner?.active || partner.id !== id) fail(409, 'VERSION_CONFLICT');
    const envVersion = process.env.WECHAT_WXACODE_ENV_VERSION ?? 'release';
    if (envVersion !== 'release' && envVersion !== 'trial' && envVersion !== 'develop') {
      fail(503, 'WXACODE_CONFIG_INVALID');
    }
    this.client ??= new WechatOpenApi({ appid, secret: process.env.WECHAT_APP_SECRET || '' });
    const image = await this.client.getWxaCodeUnlimit({
      page: 'pages/home/index', scene: partner.scene, envVersion, checkPath: envVersion === 'release',
      acceptJpeg: true,
    });
    await this.actor(req, true);
    const fresh = await resolvePartner(this.db, appid, scene);
    if (!fresh?.active || fresh.id !== id) fail(409, 'VERSION_CONFLICT');
    const mime = image[0] === 0xff ? 'image/jpeg' : 'image/png';
    return { scene, id, envVersion, imageDataUrl: 'data:' + mime + ';base64,' + image.toString('base64') };
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  async save(@Req() req: AdminRequest, @Body() body: unknown) {
    await this.actor(req, true);
    const input = object(body, ['action', 'requestKey'], ['id', 'version', 'kind', 'name', 'ruleKind', 'ruleValue', 'active', 'amount']);
    const key = text(input.requestKey, 16, 64);
    const action = text(input.action, 1, 12);
    if (!['create', 'rule', 'toggle', 'settle', 'recover'].includes(action)) fail(400, 'INVALID_REQUEST');
    const { environment, appid } = config();
    return this.db.transaction(async tx => {
      const p = await this.actor(req, true, tx);
      const keys = [environment, appid, p.staff!.staffId, 'partner.save', 'partners', key];
      const hash = sha(JSON.stringify(input));
      const prior = (await tx.query<{ payload_hash: string }>(
        `SELECT payload_hash FROM admin_operation_results WHERE environment=$1 AND appid=$2
         AND canonical_actor_id=$3 AND action=$4 AND target_id=$5 AND request_key=$6 FOR UPDATE`, keys,
      )).rows[0];
      if (prior) {
        if (prior.payload_hash !== hash) fail(409, 'IDEMPOTENCY_MISMATCH');
        return { ok: true };
      }
      const money = action === 'settle' || action === 'recover';
      const save = money ? register : action === 'create' ? createPartner : updatePartner;
      const id = await save(tx, appid, input);
      const version = action === 'create' ? 0 : Number(input.version);
      await audit(tx, p, 'partner.' + action, id, money ? '登记金额（分）' + input.amount : '代理维护', version, version + 1);
      await tx.query(
        `INSERT INTO admin_operation_results(environment,appid,canonical_actor_id,action,target_id,request_key,
          operation_id,payload_hash,state,response_code,result,created_at_ms,updated_at_ms)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'SUCCEEDED',201,$9,$10,$10)`,
        [...keys, randomUUID(), hash, JSON.stringify({ ok: true }), Date.now()],
      );
      return { ok: true };
    });
  }
}
