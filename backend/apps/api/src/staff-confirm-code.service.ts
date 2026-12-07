import { Injectable } from '@nestjs/common';
import { DatabaseService } from './database.service.js';
import { fail, object, uuid, type AdminRequest } from './admin-http.js';
import { audit, session } from './admin-session.js';
import { grantMatches } from './staff-permissions.js';
import { WechatOpenApi, WechatOpenApiError } from './wechat-openapi.js';

@Injectable()
export class StaffConfirmCodeService {
  constructor(private readonly db: DatabaseService) {}

  private codeClient?: WechatOpenApi;

  private requireCodePermission(actor: Awaited<ReturnType<typeof session>>['principal']) {
    if (actor.role !== 'ADMIN' || !actor.staff?.grants.some(grant =>
      grantMatches(grant, 'ADMIN', 'admin.accounts.manage') || grantMatches(grant, 'ADMIN', 'admin.catalog'))) {
      fail(403, 'PERMISSION_DENIED');
    }
  }

  async staffConfirmCode(req: AdminRequest, input: unknown) {
    const actor = (await session(this.db, req, true)).principal;
    this.requireCodePermission(actor);
    const body = object(input, [], ['requestId']);
    const requestId = Object.hasOwn(body, 'requestId') ? uuid(body.requestId) : '';
    const page = 'pages/staff-confirm/index';
    const scene = requestId ? requestId.replaceAll('-', '').toLowerCase() : 'entry';
    const configured = process.env.WECHAT_WXACODE_ENV_VERSION ?? 'release';
    if (configured !== 'release' && configured !== 'trial' && configured !== 'develop') {
      fail(503, 'WXACODE_CONFIG_INVALID');
    }
    const envVersion = configured;
    let image: Buffer;
    try {
      this.codeClient ??= new WechatOpenApi({
        appid: process.env.WECHAT_APP_ID || '',
        secret: process.env.WECHAT_APP_SECRET || '',
      });
      image = await this.codeClient.getWxaCodeUnlimit({
        page, scene, envVersion, checkPath: envVersion === 'release',
      });
    } catch (error) {
      fail(503, error instanceof WechatOpenApiError && error.category === 'CONFIG'
        ? 'WXACODE_CONFIG_INVALID' : 'WXACODE_UPSTREAM_FAILED');
    }
    // Revalidate the session after the upstream call before recording and returning the code.
    await this.db.transaction(async tx => {
      const current = (await session(tx, req, true, false, true)).principal;
      this.requireCodePermission(current);
      await audit(tx, current, 'staff.confirm-code.generate', requestId || 'entry', '生成员工身份确认小程序码');
    });
    return { page, scene, envVersion, imageDataUrl: 'data:image/png;base64,' + image.toString('base64') };
  }

}
