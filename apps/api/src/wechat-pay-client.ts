import { createSign, createVerify, createDecipheriv, randomBytes } from 'node:crypto';
export interface WechatPayConfig {
  appId: string;
  merchantId: string;
  serial: string;
  privateKey: string;
  apiV3Key: string;
  verificationKeys: Readonly<Record<string, string>>;
  notifyUrl: string;
}
// No environment defaults and no automatic retries: callers must persist a stable
// merchant order/refund number before sending any money-related request.
export class WechatPayApiError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super('微信支付请求未成功，请核对原单');
  }
}

export class WechatPayClient {
  constructor(private readonly config: WechatPayConfig, private readonly transport: typeof fetch = fetch) {
    if (!/^wx[a-zA-Z0-9]+$/.test(config.appId) || !/^\d+$/.test(config.merchantId) || !config.serial || Buffer.byteLength(config.apiV3Key) !== 32 || !Object.keys(config.verificationKeys).length || new URL(config.notifyUrl).protocol !== 'https:')
      throw Error('微信支付配置不完整');
  }
  private sign(value: string) { return createSign('RSA-SHA256').update(value).sign(this.config.privateKey, 'base64'); }
  verify(headers: Headers, body: string) {
    const time = headers.get('Wechatpay-Timestamp') || '';
    const nonce = headers.get('Wechatpay-Nonce') || '';
    const serial = headers.get('Wechatpay-Serial') || '';
    const signature = headers.get('Wechatpay-Signature') || '';
    const key = Object.hasOwn(this.config.verificationKeys, serial) ? this.config.verificationKeys[serial] : '';
    if (!/^\d+$/.test(time) || Math.abs(Date.now() / 1000 - Number(time)) > 300 || !nonce || !key || !signature || !createVerify('RSA-SHA256').update(`${time}\n${nonce}\n${body}\n`).verify(key, signature, 'base64'))
      throw Error('微信支付响应或通知验签失败');
  }
  private async call(method: string, path: string, data?: unknown) {
    const body = data === undefined ? '' : JSON.stringify(data), timestamp = String(Math.floor(Date.now() / 1000)), nonce = randomBytes(16).toString('hex');
    const signature = this.sign(`${method}\n${path}\n${timestamp}\n${nonce}\n${body}\n`);
    let response: Response;
    try {
      response = await this.transport('https://api.mch.weixin.qq.com' + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(10000), headers: {
          Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `WECHATPAY2-SHA256-RSA2048 mchid="${this.config.merchantId}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${this.config.serial}",signature="${signature}"`
        }, ...(body ? {
          body
        } : {})
      });
    }
    catch {
      throw Error('微信支付结果未明，请核对原请求');
    }
    const raw = await response.text();
    if (Buffer.byteLength(raw) > 262144)
      throw Error('微信支付响应过大');
    this.verify(response.headers, raw);
    if (!response.ok) {
      const value: unknown = raw ? JSON.parse(raw) : null;
      const code = value && typeof value === 'object' && 'code' in value ? value.code : undefined;
      throw new WechatPayApiError(response.status,
        typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'UNKNOWN');
    }
    return raw ? JSON.parse(raw) : null;
  }
  private id(value: string) { if (!/^[A-Za-z0-9_-]{1,32}$/.test(value))
    throw Error('商户单号无效'); return encodeURIComponent(value); }
  async prepay(input: {
    outTradeNo: string;
    openid: string;
    amountFen: number;
    description: string;
    deadline: string;
  }) {
    this.id(input.outTradeNo);
    if (!input.openid || !input.description || Buffer.byteLength(input.description) > 127 || !Number.isSafeInteger(input.amountFen) || input.amountFen <= 0 || !(Date.parse(input.deadline) > Date.now()))
      throw Error('支付参数无效');
    const r = await this.call('POST', '/v3/pay/transactions/jsapi', {
      appid: this.config.appId, mchid: this.config.merchantId, description: input.description, out_trade_no: input.outTradeNo, time_expire: input.deadline, notify_url: this.config.notifyUrl, amount: {
        total: input.amountFen, currency: 'CNY'
      }, payer: {
        openid: input.openid
      }
    });
    if (typeof r?.prepay_id !== 'string' || !r.prepay_id)
      throw Error('预支付结果无效');
    const timeStamp = String(Math.floor(Date.now() / 1000)), nonceStr = randomBytes(16).toString('hex'), pkg = 'prepay_id=' + r.prepay_id;
    return {
      timeStamp, nonceStr, package: pkg, signType: 'RSA' as const, paySign: this.sign(`${this.config.appId}\n${timeStamp}\n${nonceStr}\n${pkg}\n`)
    };
  }
  query(outTradeNo: string) { return this.call('GET', `/v3/pay/transactions/out-trade-no/${this.id(outTradeNo)}?mchid=${this.config.merchantId}`); }
  close(outTradeNo: string) { return this.call('POST', `/v3/pay/transactions/out-trade-no/${this.id(outTradeNo)}/close`, {
    mchid: this.config.merchantId
  }); }
  private refundNumber(value: string) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw Error('商户退款单号无效');
    return encodeURIComponent(value);
  }
  get refundNotifyUrl() { return this.config.notifyUrl; }
  refund(input: {
    notifyUrl?: string;
    outTradeNo: string;
    outRefundNo: string;
    totalFen: number;
    refundFen: number;
  }) {
    this.id(input.outTradeNo);
    this.refundNumber(input.outRefundNo);
    if (!Number.isSafeInteger(input.totalFen) || !Number.isSafeInteger(input.refundFen) || input.refundFen <= 0 || input.refundFen > input.totalFen)
      throw Error('退款金额无效');
    return this.call('POST', '/v3/refund/domestic/refunds', {
      out_trade_no: input.outTradeNo, out_refund_no: input.outRefundNo, notify_url: input.notifyUrl ?? this.config.notifyUrl, amount: {
        refund: input.refundFen, total: input.totalFen, currency: 'CNY'
      }
    });
  }
  queryRefund(outRefundNo: string) { return this.call('GET', '/v3/refund/domestic/refunds/' + this.refundNumber(outRefundNo)); }
  notification(headers: Headers, raw: string) {
    if (Buffer.byteLength(raw) > 262144)
      throw Error('通知过大');
    this.verify(headers, raw);
    const envelope = JSON.parse(raw), r = envelope.resource;
    if (!envelope.id || ![
      'TRANSACTION.SUCCESS', 'REFUND.SUCCESS', 'REFUND.ABNORMAL', 'REFUND.CLOSED'
    ].includes(envelope.event_type) || r?.algorithm !== 'AEAD_AES_256_GCM' || typeof r.nonce !== 'string' || Buffer.byteLength(r.nonce) !== 12 || typeof r.ciphertext !== 'string')
      throw Error('通知结构无效');
    const ciphertext = Buffer.from(r.ciphertext, 'base64');
    if (ciphertext.length < 16)
      throw Error('通知密文无效');
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(this.config.apiV3Key), Buffer.from(r.nonce));
    decipher.setAuthTag(ciphertext.subarray(-16));
    decipher.setAAD(Buffer.from(r.associated_data || ''));
    const resource = JSON.parse(Buffer.concat([
      decipher.update(ciphertext.subarray(0, -16)), decipher.final()
    ]).toString('utf8'));
    if (resource.mchid !== this.config.merchantId || (envelope.event_type === 'TRANSACTION.SUCCESS' && resource.appid !== this.config.appId))
      throw Error('通知收款主体不一致');
    return {
      eventId: envelope.id, eventType: envelope.event_type, resource
    };
  }
}
