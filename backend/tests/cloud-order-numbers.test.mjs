import assert from 'node:assert/strict';
import test from 'node:test';
import { merchantReference, receiptNumber, tradeNumber, uuidNumber } from '../apps/api/dist/cloud-order-numbers.js';
import { lookupOrderId } from '../apps/api/dist/admin-orders-search.js';

const id = 'aa330000-1234-4567-8123-123456789012';
const no = 'aa330000123445678123123456789012';

test('merchant number round trips and legacy references still locate the same order', () => {
  assert.equal(tradeNumber(id), no);
  assert.equal(uuidNumber(no), id);
  for (const ref of [no, 'LA' + no.toUpperCase()]) {
    assert.equal(merchantReference(ref), no);
    assert.equal(lookupOrderId(ref), id);
  }
  assert.equal(lookupOrderId(id), id);
  assert.equal(merchantReference('LA123'), undefined);
});

test('only a matching paid receipt supplies the WeChat transaction number', () => {
  const payment = {
    orderId: id, tradeNo: no, state: 'PAID',
    paidAt: '2026-01-01T00:00:00Z', transactionId: '4200000000000000000000000001',
  };
  assert.equal(receiptNumber(id, payment), payment.transactionId);
  assert.equal(receiptNumber(id), undefined);
  assert.equal(receiptNumber(id, { ...payment, state: 'READY' }), undefined);
  assert.equal(receiptNumber(id, { ...payment, state: 'REVIEW' }), undefined);
  assert.throws(() => receiptNumber(id, { ...payment, tradeNo: 'invalid' }));
  assert.throws(() => receiptNumber(id, { ...payment, orderId: 'other' }));
});
