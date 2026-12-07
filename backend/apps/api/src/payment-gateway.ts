import { BadRequestException, ConflictException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { CatalogService } from './catalog.service.js';

export interface PaymentIntent {
  id: string; orderId: string; amountFen: number; currency: 'CNY'; appId: string; merchantId: string; deadline: string;
}
export interface GatewayResult extends PaymentIntent {
  state: 'ABSENT' | 'UNPAID' | 'PAID' | 'CLOSED' | 'UNKNOWN'; transactionId?: string; paidAt?: string;
}
export interface PaymentGateway {
  ensure(intent: PaymentIntent): Promise<GatewayResult>;
  query(intent: PaymentIntent): Promise<GatewayResult>;
  close(intent: PaymentIntent): Promise<GatewayResult>;
}

// LOCAL simulator, not the WeChat Pay API. A separate, durable authority lets tests
// exercise lost responses, process restarts and competing pay/close operations.
@Injectable()
export class LocalPaymentGateway implements PaymentGateway {
  constructor(@Inject(CatalogService) private readonly catalog: CatalogService) {}
  async ensure(intent: PaymentIntent): Promise<GatewayResult> {
    return this.catalog.transaction(db => {
      const row = db.prepare('SELECT body FROM local_payment_gateway WHERE id=?').get(intent.id);
      if (row) return JSON.parse(String(row.body)); // Never reopen a CLOSED tombstone.
      const result: GatewayResult = { ...intent, state: 'UNPAID' };
      db.prepare('INSERT INTO local_payment_gateway VALUES(?,?)').run(intent.id, JSON.stringify(result));
      return result;
    });
  }
  async query(intent: PaymentIntent): Promise<GatewayResult> {
    return this.catalog.transaction(db => {
      const row = db.prepare('SELECT body FROM local_payment_gateway WHERE id=?').get(intent.id);
      return row ? JSON.parse(String(row.body)) : { ...intent, state: 'ABSENT' };
    });
  }
  async close(intent: PaymentIntent): Promise<GatewayResult> {
    return this.catalog.transaction(db => {
      const row = db.prepare('SELECT body FROM local_payment_gateway WHERE id=?').get(intent.id);
      const result: GatewayResult = row ? JSON.parse(String(row.body)) : { ...intent, state: 'UNPAID' };
      if (result.state !== 'PAID') {
        result.state = 'CLOSED';
        db.prepare('INSERT INTO local_payment_gateway VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(intent.id, JSON.stringify(result));
      }
      return result;
    });
  }
  async simulatePay(intent: PaymentIntent): Promise<GatewayResult> {
    return this.catalog.transaction(db => {
      const row = db.prepare('SELECT body FROM local_payment_gateway WHERE id=?').get(intent.id);
      if (!row) throw new ConflictException('请先准备本地支付单');
      const result: GatewayResult = JSON.parse(String(row.body));
      if (result.state === 'PAID') return result;
      if (result.state !== 'UNPAID' || Date.now() >= Date.parse(result.deadline)) throw new ConflictException('付款已截止或支付单已关闭，请核对结果');
      result.state = 'PAID'; result.paidAt = new Date().toISOString(); result.transactionId = `SIM-${intent.id}`;
      db.prepare('UPDATE local_payment_gateway SET body=? WHERE id=?').run(JSON.stringify(result), intent.id);
      return result;
    });
  }
  private secret() {
    return this.catalog.transaction(db => {
      db.prepare('INSERT OR IGNORE INTO catalog_meta(key,value) VALUES(?,?)').run('local-payment-signing-key', randomBytes(32).toString('hex'));
      return String(db.prepare('SELECT value FROM catalog_meta WHERE key=?').get('local-payment-signing-key')!.value);
    });
  }
  notification(paymentId: string) {
    const payload = JSON.stringify({ eventId: `local-paid-${paymentId}`, paymentId });
    return { payload, signature: createHmac('sha256', this.secret()).update(payload).digest('hex') };
  }
  verify(input: unknown): { eventId: string; paymentId: string; payload: string } {
    const value = input as Record<string, unknown> | null;
    if (!value || typeof value.payload !== 'string' || value.payload.length > 2048 || typeof value.signature !== 'string' || !/^[0-9a-f]{64}$/.test(value.signature)) throw new UnauthorizedException('本地通知签名无效');
    const expected = createHmac('sha256', this.secret()).update(value.payload).digest();
    if (!timingSafeEqual(expected, Buffer.from(value.signature, 'hex'))) throw new UnauthorizedException('本地通知签名无效');
    let event: Record<string, unknown>;
    try { event = JSON.parse(value.payload); } catch { throw new BadRequestException('通知内容无效'); }
    if (!event || typeof event.eventId !== 'string' || event.eventId.length > 128 || !event.eventId || typeof event.paymentId !== 'string' || event.paymentId.length > 80) throw new BadRequestException('通知标识无效');
    return { eventId: event.eventId, paymentId: event.paymentId, payload: value.payload };
  }
}
