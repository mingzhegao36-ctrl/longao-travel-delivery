import { fail, text, uuid } from './admin-http.js';
import { merchantReference } from './cloud-order-numbers.js';
import type { CloudOrder } from './cloud-bus-order-types.js';
import type { OrderListReader, OrderListRow } from './cloud-order-list-read-port.js';

function exactOrderId(value: string) {
  const merchant = merchantReference(value);
  if (merchant) {
    return merchant.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  }
  if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) return value.toLowerCase();
  return undefined;
}

export function lookupOrderId(input: unknown) {
  const value = text(input);
  return exactOrderId(value) ?? uuid(value);
}

export function orderSearchTerm(input: unknown) {
  if (typeof input !== 'string' || /\p{Cc}/u.test(input)) fail(400, 'INVALID_REQUEST');
  const trimmed = input.trim();
  if (!trimmed || [...trimmed].length > 64) fail(400, 'INVALID_REQUEST');
  const value = trimmed.toLowerCase();
  const digits = value.replace(/[\s-]/g, '');
  return { value, id: exactOrderId(value), phone: /^\+?\d+$/.test(digits) ? digits : undefined };
}

export function matchesOrder(order: CloudOrder, term: ReturnType<typeof orderSearchTerm>) {
  return order.orderNo.toLowerCase().includes(term.value)
    || (term.phone !== undefined && order.contact?.phone?.replace(/[\s-]/g, '').includes(term.phone))
    || order.contact?.name?.toLowerCase().includes(term.value)
    || order.passengers.some(person => person.name?.toLowerCase().includes(term.value));
}

export async function scanOrderSnapshots<T>(
  reader: OrderListReader, term: ReturnType<typeof orderSearchTerm>,
  open: (row: OrderListRow) => CloudOrder, summary: (order: CloudOrder) => T,
) {
  const items: T[] = [];
  let after = '';
  for (let batch = 0; batch < 10; batch++) {
    const rows = await reader.snapshots(after);
    for (const [index, row] of rows.entries()) {
      after = row.id;
      const order = open(row);
      if (!matchesOrder(order, term)) continue;
      items.push(summary(order));
      if (items.length === 30) {
        const more = index + 1 < rows.length || (rows.length === reader.batchSize && await reader.hasAfter(after));
        return { items, nextCursor: more ? after : null, truncated: false };
      }
    }
    if (rows.length < reader.batchSize) return { items, nextCursor: null, truncated: false };
  }
  const more = await reader.hasAfter(after);
  return { items, nextCursor: more ? after : null, truncated: more };
}
