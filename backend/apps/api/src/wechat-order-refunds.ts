import { ServiceUnavailableException } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Payment } from './cloud-ticket-types.js';

type Fields = Record<string, string>;
export interface ChannelRefund { number: string; id: string; fen: number; state: string; settledAt?: string }

function unavailable(): never {
  throw new ServiceUnavailableException('微信整单退款记录未能核实，请稍后核对后再办理补退');
}
function signature(fields: Fields, key: string) {
  const canonical = Object.keys(fields).filter(k => k !== 'sign' && fields[k] !== '').sort()
    .map(k => k + '=' + fields[k]).join('&');
  return createHmac('sha256', key).update(canonical + '&key=' + key).digest('hex').toUpperCase();
}
function parse(xml: string): Fields {
  const body = /^<xml>\s*([\s\S]*?)\s*<\/xml>$/.exec(xml.trim())?.[1];
  if (!body || body.length > 131072) return unavailable();
  const fields: Fields = Object.create(null);
  const tag = /<([a-zA-Z0-9_]+)>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<&]*))<\/\1>\s*/gy;
  let end = 0;
  while (end < body.length) {
    const part = tag.exec(body);
    if (!part || Object.hasOwn(fields, part[1])) return unavailable();
    fields[part[1]] = part[2] ?? part[3];
    end = tag.lastIndex;
  }
  return fields;
}
// V3 lookup by merchant refund number alone cannot discover manual merchant-console refunds.
export async function wechatOrderRefunds(payment: Payment, transport = fetch): Promise<ChannelRefund[]> {
  const key = process.env.WECHAT_PAY_API_V2_KEY;
  if (!key || key.length !== 32) throw new ServiceUnavailableException('补退前需要配置微信支付 APIv2 密钥以核对整单退款');
  if (![payment.appId, payment.merchantId, payment.transactionId].every(v => v && /^[a-zA-Z0-9]+$/.test(v))) return unavailable();
  const rows: ChannelRefund[] = [];
  let total: number | undefined;
  do {
    const args: Fields = { appid: payment.appId, mch_id: payment.merchantId, transaction_id: payment.transactionId!,
      nonce_str: randomBytes(16).toString('hex'), offset: String(rows.length), sign_type: 'HMAC-SHA256' };
    args.sign = signature(args, key);
    const request = '<xml>' + Object.entries(args).map(([k, v]) => '<' + k + '>' + v + '</' + k + '>').join('') + '</xml>';
    const result = await transport('https://api.mch.weixin.qq.com/pay/refundquery', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000), body: request,
      headers: { 'content-type': 'text/xml; charset=utf-8' },
    }).catch(unavailable);
    if (!result.ok) return unavailable();
    const data = parse(await result.text());
    if (data.return_code !== 'SUCCESS' || data.result_code !== 'SUCCESS' || !/^[A-F0-9]{64}$/.test(data.sign || '')
      || !timingSafeEqual(Buffer.from(signature(data, key)), Buffer.from(data.sign))
      || data.appid !== payment.appId || data.mch_id !== payment.merchantId || data.transaction_id !== payment.transactionId
      || data.out_trade_no !== payment.tradeNo || data.total_fee !== String(payment.amountFen)
      || (data.fee_type && data.fee_type !== 'CNY')) return unavailable();
    const count = Number(data.refund_count);
    const expected = Number(data.total_refund_count);
    if (!Number.isSafeInteger(count) || count < 1 || count > 10 || !Number.isSafeInteger(expected)
      || expected > 20 || expected < rows.length + count || (total !== undefined && total !== expected)) return unavailable();
    total = expected;
    for (let i = 0; i < count; i++) {
      const number = data['out_refund_no_' + i];
      const id = data['refund_id_' + i];
      const state = data['refund_status_' + i];
      const fen = Number(data['refund_fee_' + i]);
      if (!number || !id || !Number.isSafeInteger(fen) || fen < 1 || !state
        || rows.some(row => row.id === id || row.number === number)) return unavailable();
      const rawTime = data['refund_success_time_' + i];
      const settledAt = rawTime && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(rawTime)
        ? rawTime.replace(' ', 'T') + '+08:00' : undefined;
      rows.push({ number, id, state, fen, settledAt });
    }
  } while (rows.length < total);
  return rows;
}
