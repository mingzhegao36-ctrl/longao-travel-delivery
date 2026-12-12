// WeChat OpenAPI transport. Reads retry only expired tokens; send never retries a POST.
export type OpenApiStage = 'CONFIG' | 'TOKEN' | 'TEMPLATES' | 'SEND' | 'PHONE' | 'WXACODE';
export class WechatOpenApiError extends Error {
  constructor(public readonly stage: OpenApiStage, public readonly category: 'CONFIG' | 'NETWORK' | 'HTTP' | 'PROTOCOL' | 'WECHAT', public readonly code?: number) {
    super(`微信接口检查失败：${stage}/${category}${code === undefined ? '' : '/' + code}`);
    this.name = 'WechatOpenApiError';
  }
}
export interface SubscriptionTemplate { id: string; title: string; type: number; fields: string[]; keywords: { label: string; key: string }[] }
const origin = 'https://api.weixin.qq.com';
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
export class WechatOpenApi {
  #appid: string;
  #secret: string;
  #phoneMode: 'direct' | 'cloudrun';
  #cached?: { value: string; until: number };
  #pending?: Promise<string>;
  constructor(
    config: { appid: string; secret: string; phoneMode?: 'direct' | 'cloudrun' },
    private readonly transport: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {
    if (!/^wx[a-f0-9]{16}$/.test(config.appid) || !/^[a-fA-F0-9]{32}$/.test(config.secret)) throw new WechatOpenApiError('CONFIG', 'CONFIG');
    if (config.phoneMode !== undefined && !['direct', 'cloudrun'].includes(config.phoneMode)) {
      throw new WechatOpenApiError('CONFIG', 'CONFIG');
    }
    this.#appid = config.appid; this.#secret = config.secret;
    this.#phoneMode = config.phoneMode ?? 'direct';
  }
  private async request(stage: OpenApiStage, url: string, init: RequestInit): Promise<Record<string, unknown>> {
    let response: Response;
    try { response = await this.transport(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10000) }); }
    catch { throw new WechatOpenApiError(stage, 'NETWORK'); } // Never attach raw URL, credential, body or transport cause.
    if (!response.ok) throw new WechatOpenApiError(stage, 'HTTP', response.status);
    let data: unknown;
    try {
      const reader = response.body?.getReader(); if (!reader) throw Error();
      const chunks: Uint8Array[] = []; let size = 0;
      for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.length;
        if (size > 512 * 1024) { await reader.cancel(); throw Error(); } chunks.push(value); }
      data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { throw new WechatOpenApiError(stage, 'PROTOCOL'); }
    if (!record(data)) throw new WechatOpenApiError(stage, 'PROTOCOL');
    if (data.errcode !== undefined && data.errcode !== 0) {
      if (!Number.isSafeInteger(data.errcode)) throw new WechatOpenApiError(stage, 'PROTOCOL');
      throw new WechatOpenApiError(stage, 'WECHAT', data.errcode as number);
    }
    return data;
  }
  private async token(): Promise<string> {
    if (this.#cached && this.now() < this.#cached.until) return this.#cached.value;
    if (this.#pending) return this.#pending;
    this.#pending = (async () => {
      const started = this.now();
      const body = await this.request('TOKEN', origin + '/cgi-bin/stable_token', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ grant_type: 'client_credential', appid: this.#appid, secret: this.#secret, force_refresh: false }),
      });
      if (typeof body.access_token !== 'string' || !body.access_token || body.access_token.length > 4096 ||
          !Number.isSafeInteger(body.expires_in) || Number(body.expires_in) < 1 || Number(body.expires_in) > 7200) throw new WechatOpenApiError('TOKEN', 'PROTOCOL');
      const lifetime = Number(body.expires_in) * 1000;
      this.#cached = { value: body.access_token, until: started + lifetime - Math.min(60000, lifetime / 10) };
      return body.access_token;
    })();
    try { return await this.#pending; } finally { this.#pending = undefined; }
  }
  async getWxaCodeUnlimit(input: {
    page: string;
    scene: string;
    envVersion: 'release' | 'trial' | 'develop';
    checkPath: boolean;
    acceptJpeg?: boolean;
  }): Promise<Buffer> {
    const token = await this.token();
    let response: Response;
    try {
      response = await this.transport(origin + '/wxa/getwxacodeunlimit?'
        + new URLSearchParams({ access_token: token }), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          page: input.page,
          scene: input.scene,
          env_version: input.envVersion,
          check_path: input.checkPath,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new WechatOpenApiError('WXACODE', 'NETWORK');
    }
    if (!response.ok) throw new WechatOpenApiError('WXACODE', 'HTTP', response.status);
    let bytes: Buffer;
    try {
      const reader = response.body?.getReader();
      if (!reader) throw Error();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 2 * 1024 * 1024) {
          await reader.cancel();
          throw Error();
        }
        chunks.push(value);
      }
      bytes = Buffer.concat(chunks);
    } catch {
      throw new WechatOpenApiError('WXACODE', 'PROTOCOL');
    }
    // Check JSON before trusting content-type: upstream errors may be mislabeled.
    let data: unknown;
    try {
      data = JSON.parse(bytes.toString('utf8'));
    } catch {
      data = undefined;
    }
    if (record(data) && Number.isSafeInteger(data.errcode) && data.errcode !== 0) {
      throw new WechatOpenApiError('WXACODE', 'WECHAT', data.errcode as number);
    }
    if (data !== undefined || !bytes.length) throw new WechatOpenApiError('WXACODE', 'PROTOCOL');
    const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = bytes.length > 5 && bytes.readUIntBE(0, 3) === 0xffd8ff
      && bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
    if (!png && !(input.acceptJpeg && jpeg)) throw new WechatOpenApiError('WXACODE', 'PROTOCOL');
    return bytes;
  }

  async phoneNumber(code: string): Promise<string> {
    // Cloud Run's enabled OpenAPI service authenticates this allowlisted endpoint.
    // Keep HTTPS verification and never retry or fall back after consuming a phone code.
    const query = this.#phoneMode === 'cloudrun'
      ? '' : '?' + new URLSearchParams({ access_token: await this.token() });
    const body = await this.request('PHONE', origin + '/wxa/business/getuserphonenumber' + query, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }),
    });
    const info = body.phone_info;
    if (body.errcode !== 0 || !record(info) || !record(info.watermark) || info.watermark.appid !== this.#appid
      || String(info.countryCode) !== '86' || typeof info.purePhoneNumber !== 'string'
      || !/^1[3-9]\d{9}$/.test(info.purePhoneNumber)) throw new WechatOpenApiError('PHONE', 'PROTOCOL');
    return info.purePhoneNumber;
  }

  async templates(): Promise<SubscriptionTemplate[]> {
    for (let retry = 0; ; retry++) {
      const token = await this.token();
      try {
        const body = await this.request('TEMPLATES', origin + '/wxaapi/newtmpl/gettemplate?' + new URLSearchParams({ access_token: token }), { method: 'GET' });
        if (!Array.isArray(body.data) || body.data.length > 1000) throw new WechatOpenApiError('TEMPLATES', 'PROTOCOL');
        return body.data.map((t: unknown) => {
          if (!record(t) || typeof t.priTmplId !== 'string' || !t.priTmplId || t.priTmplId.length > 256 ||
              typeof t.title !== 'string' || t.title.length > 200 || typeof t.content !== 'string' || t.content.length > 20000 ||
              !Number.isSafeInteger(t.type)) throw new WechatOpenApiError('TEMPLATES', 'PROTOCOL');
          const keywords = [...t.content.matchAll(/([^\n{}]+?)\s*[：:]\s*\{\{([a-z][a-z_]*\d+)\.DATA\}\}/g)].map(m => ({ label:m[1]!.trim(),key:m[2]! }));
          return { id: t.priTmplId, title: t.title, type: t.type as number, fields: [...new Set([...t.content.matchAll(/\{\{([a-z][a-z_]*\d+)\.DATA\}\}/g)].map(m => m[1]))], keywords };
        });
      } catch (e) {
        // A bounded retry only for this GET; do not force-refresh tokens used by other services.
        if (retry === 0 && e instanceof WechatOpenApiError && e.category === 'WECHAT' && [40001, 40014, 42001].includes(e.code!)) {
          if (this.#cached?.value === token) this.#cached = undefined;
          continue;
        }
        throw e;
      }
    }
  }
  // A POST is never retried here: a transport failure may have happened after acceptance.
  async sendSubscription(payload: { touser: string; template_id: string; page: string; miniprogram_state: 'trial'|'formal'; data: Record<string,{value:string}> }) {
    const token = await this.token();
    const body = await this.request('SEND', origin + '/cgi-bin/message/subscribe/send?' + new URLSearchParams({access_token:token}), {
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...payload,lang:'zh_CN'}),
    });
    if(body.errcode !== 0) throw new WechatOpenApiError('SEND','PROTOCOL');
    return {status:'API_ACCEPTED' as const};
  }
}
