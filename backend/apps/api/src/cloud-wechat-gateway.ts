import { ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { WechatPayClient } from './wechat-pay-client.js';

@Injectable()
export class CloudWechatGateway {
  enabled() {
    return process.env.CLOUD_TICKETING_ENABLED === 'true' && process.env.WECHAT_PAY_ENABLED === 'true';
  }
  account() {
    const appId = process.env.WECHAT_APP_ID || '';
    const merchantId = process.env.WECHAT_PAY_MCH_ID || '';
    if (!/^wx[a-zA-Z0-9_]+$/.test(appId) || !/^\d+$/.test(merchantId)) {
      throw new ServiceUnavailableException('微信支付主体尚未配置');
    }
    return { appId, merchantId };
  }
  client(): WechatPayClient {
    try {
      return new WechatPayClient({
        ...this.account(), serial: process.env.WECHAT_PAY_SERIAL || '',
        privateKey: process.env.WECHAT_PAY_PRIVATE_KEY || '',
        apiV3Key: process.env.WECHAT_PAY_API_V3_KEY || '',
        verificationKeys: JSON.parse(process.env.WECHAT_PAY_PUBLIC_KEYS || '{}'),
        notifyUrl: process.env.WECHAT_PAY_NOTIFY_URL || '',
      });
    } catch {
      throw new ServiceUnavailableException('微信支付配置未就绪');
    }
  }
  assertAccount(payment: { appId: string; merchantId: string }) {
    const current = this.account();
    if (current.appId !== payment.appId || current.merchantId !== payment.merchantId) {
      throw new ConflictException('支付配置与原收款主体不一致');
    }
  }
}
