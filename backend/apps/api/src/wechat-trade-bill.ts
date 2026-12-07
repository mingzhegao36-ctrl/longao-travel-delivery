import { createHash } from 'node:crypto';

export type EntryKind = 'PAYMENT' | 'REFUND';
export interface BillEntry {
  kind: EntryKind;
  key: string;
  tradeNo: string;
  transactionId: string;
  providerId: string;
  currency: string;
  amountFen: number;
  line: number;
}
export interface LocalEntry extends Omit<BillEntry, 'line'> {
  verified: boolean;
  day?: string;
  earliestDay?: string;
  latestDay?: string;
}
export function beijingDay(ms: number) {
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
}
export function dateInput(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))
    || new Date(Date.parse(date)).toISOString().slice(0, 10) !== date) throw Error('账单日期无效');
  return date;
}
function fen(value: string) {
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(value)) throw Error('账单金额格式无效');
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
function field(header: string[], name: string) {
  const index = header.indexOf(name);
  if (index < 0 || header.indexOf(name, index + 1) >= 0) throw Error('账单表头缺失或重复');
  return index;
}
const columns = (line: string) => line.split(',').map(value => value.replace(/^\x60/, '').trim());
export function parseBill(csv: string, day: string, appid: string, merchant: string) {
  dateInput(day);
  const lines = csv.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  const head = columns(lines[0]);
  if (head.includes('退款申请时间') || head.includes('退款成功时间')) throw Error('需要 ALL 类型明细账单');
  const indices = ['交易时间', '公众账号ID', '商户号', '特约商户号', '微信订单号', '商户订单号', '交易状态',
    '货币种类', '订单金额', '微信退款单号', '商户退款单号', '申请退款金额'].map(name => field(head, name));
  const summaryAt = lines.findIndex(line => line.startsWith('总交易单数,'));
  if (summaryAt < 1 || summaryAt !== lines.length - 2) throw Error('缺少完整账单汇总');
  const summary = columns(lines[summaryAt]);
  const totals = columns(lines[summaryAt + 1]);
  if (totals.length !== summary.length || totals[field(summary, '总交易单数')] !== String(summaryAt - 1)) {
    throw Error('账单明细笔数与汇总不符');
  }
  const entries: BillEntry[] = [];
  let paymentTotal = 0;
  let refundTotal = 0;
  let excludedApps = 0;
  for (let i = 1; i < summaryAt; i++) {
    const values = columns(lines[i]);
    if (values.length !== head.length) throw Error('账单行列数与表头不符');
    const [time, app, mch, sub, transactionId, tradeNo, state, currency, total, refundId, refundNo, refund] =
      indices.map(index => values[index]);
    if (!/^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time) || time.slice(0, 10) !== day) {
      throw Error('交易时间与所选北京时间账日不一致');
    }
    if (mch !== merchant || (sub !== '0' && sub !== '')) throw Error('请提供同一普通商户号的直连交易账单');
    paymentTotal += fen(total);
    refundTotal += fen(refund);
    if (!Number.isSafeInteger(paymentTotal) || !Number.isSafeInteger(refundTotal)) throw Error('账单总额超限');
    if (app !== appid) {
      excludedApps++;
      continue;
    }
    if (state !== 'SUCCESS' && state !== 'REFUND') throw Error('本应用账单含未支持的交易类型，需单独核对');
    const isPay = state === 'SUCCESS';
    if ((isPay && fen(refund) !== 0) || (!isPay && fen(total) !== 0)) throw Error('交易类型与金额列不一致');
    if (!tradeNo || !transactionId || transactionId === '0'
      || (!isPay && (!refundId || refundId === '0' || !refundNo || refundNo === '0'))) {
      throw Error('账单缺少可核对的交易单号');
    }
    entries.push({
      kind: isPay ? 'PAYMENT' : 'REFUND',
      key: isPay ? tradeNo : refundNo,
      tradeNo,
      transactionId,
      providerId: isPay ? transactionId : refundId,
      currency,
      amountFen: fen(isPay ? total : refund),
      line: i + 1,
    });
  }
  if (paymentTotal !== fen(totals[field(summary, '订单总金额')]) || refundTotal !== fen(totals[field(summary, '申请退款总金额')])) {
    throw Error('账单原订单或申请退款金额与文件汇总不符');
  }
  return { entries, excludedApps };
}

export function compareBill(bill: ReturnType<typeof parseBill>, local: LocalEntry[], day: string) {
  const id = (r: { kind: EntryKind; key: string }) => r.kind + ':' + r.key;
  const buckets = new Map<string, BillEntry[]>();
  const ledger = new Map<string, LocalEntry>();
  for (const r of bill.entries) {
    const key = id(r);
    const bucket = buckets.get(key) || [];
    bucket.push(r);
    buckets.set(key, bucket);
  }
  for (const r of local) {
    if (ledger.has(id(r))) throw Error('本地原交易或退款尝试编号不唯一');
    ledger.set(id(r), r);
  }
  const summary = {
    PAYMENT: { matched: 0, channelRows: 0, channelFen: 0, localDatedRows: 0, localDatedFen: 0 },
    REFUND: { matched: 0, channelRows: 0, channelFen: 0, localDatedRows: 0, localDatedFen: 0, datedByBillOnly: 0 },
  };
  const differences = [];
  for (const key of [...new Set([...buckets.keys(), ...ledger.keys()])].sort()) {
    const rows = buckets.get(key) || [];
    const item = ledger.get(key);
    const entry = rows[0];
    const kind = (entry || item)!.kind;
    const totals = summary[kind];
    const possibleDay = item?.earliestDay && item.earliestDay <= day && (!item.latestDay || item.latestDay >= day);
    if (!entry && item?.day !== day && !(item && !item.day && possibleDay)) continue;
    const reasons: string[] = [];
    for (const row of rows) {
      totals.channelRows++;
      totals.channelFen += row.amountFen;
    }
    if (item?.verified && item.day === day) {
      totals.localDatedRows++;
      totals.localDatedFen += item.amountFen;
    }
    if (rows.length > 1) reasons.push('DUPLICATE_CHANNEL_ROWS');
    if (!item) reasons.push('LOCAL_MISSING');
    else if (!entry) {
      reasons.push(item.day === day && item.verified ? 'CHANNEL_MISSING' : 'DAY_OR_ACCEPTANCE_UNCONFIRMED');
    } else {
      if (kind === 'REFUND' && !item.day && item.verified) summary.REFUND.datedByBillOnly++;
      if (!item.verified) reasons.push('LOCAL_RECEIPT_UNCONFIRMED');
      if ((item.day && item.day !== day) || (!item.day && item.earliestDay && item.earliestDay > day)
        || (!item.day && item.latestDay && item.latestDay < day)) reasons.push('CROSS_DAY');
      if (item.amountFen !== entry.amountFen) reasons.push('AMOUNT_MISMATCH');
      if (item.currency !== entry.currency) reasons.push('CURRENCY_MISMATCH');
      if (item.tradeNo !== entry.tradeNo || item.transactionId !== entry.transactionId
        || item.providerId !== entry.providerId) reasons.push('REFERENCE_MISMATCH');
    }
    if (reasons.length) {
      differences.push({
        kind,
        referenceHash: createHash('sha256').update(key).digest('hex').slice(0, 20),
        billLines: rows.map(row => row.line),
        channelFen: entry?.amountFen ?? null,
        localFen: item?.amountFen ?? null,
        localDay: item?.day || null,
        reasons,
      });
    } else totals.matched++;
  }
  return { day, summary, excludedOtherAppRows: bill.excludedApps, differences };
}
