import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DatabaseService } from './database.service.js';
import { CloudTicketStore } from './cloud-ticket-store.js';
import { CloudCatalogService } from './cloud-catalog.service.js';
import { CloudTravellersService } from './cloud-travellers.service.js';
import { readTicketLedger } from './ticket-bill-ledger.js';
import { compareBill, parseBill } from './wechat-trade-bill.js';

async function main() {
  const { values } = parseArgs({ options: {
    bill: { type: 'string' },
    date: { type: 'string' },
    out: { type: 'string' },
    sha1: { type: 'string' },
    help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('node apps/api/dist/reconcile-ticket-bill.js --bill ALL.csv --date YYYY-MM-DD [--sha1 HASH] [--out report.json]');
    return;
  }
  const appid = process.env.WECHAT_APP_ID;
  const merchant = process.env.WECHAT_PAY_MCH_ID;
  if (!values.bill || !values.date || !appid || !merchant) throw Error('需要原始 ALL 账单、北京时间账日和商户配置');
  if ((await stat(values.bill)).size > 128 * 1024 * 1024) throw Error('账单超过本机单文件读取上限');
  const raw = await readFile(values.bill);
  const sha256 = createHash('sha256').update(raw).digest('hex');
  if (values.sha1 !== undefined && (!/^[0-9a-f]{40}$/i.test(values.sha1)
    || createHash('sha1').update(raw).digest('hex') !== values.sha1.toLowerCase())) {
    throw Error('账单与提供的原文件摘要不符');
  }
  let decoded: string;
  let encoding = 'utf-8';
  try {
    decoded = new TextDecoder(encoding, { fatal: true }).decode(raw);
  } catch {
    encoding = 'gb18030';
    decoded = new TextDecoder(encoding, { fatal: true }).decode(raw);
  }
  const bill = parseBill(decoded, values.date, appid, merchant);
  const db = new DatabaseService();
  try {
    if (db.dialect !== 'mysql' || !db.configured()) throw Error('需提供 MySQL 只读访问配置');
    const store = new CloudTicketStore(db, new CloudCatalogService(db), new CloudTravellersService(db));
    const local = await readTicketLedger(db, store, appid, merchant, values.date, bill.entries);
    const result = compareBill(bill, local, values.date);
    const report = {
      ...result,
      scope: 'BUS_WECHAT_ALL',
      scopeHash: createHash('sha256').update(appid + ':' + merchant).digest('hex').slice(0, 20),
      refundBasis: 'PROVIDER_ACCEPTANCE',
      encoding,
      issuedAt: new Date().toISOString(),
      sourceSha256: sha256,
      downloadChecksumCompared: !!values.sha1,
      status: result.differences.length ? 'REVIEW_REQUIRED' : bill.entries.length ? 'COMPARED' : 'NO_SCOPED_ROWS',
    };
    const json = JSON.stringify(report, null, 2) + '\n';
    if (values.out) await writeFile(values.out, json, { flag: 'wx', mode: 0o600 });
    else process.stdout.write(json);
    if (report.status !== 'COMPARED') process.exitCode = 2;
  } finally {
    await db.onModuleDestroy();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    // Paths, database errors and source rows can contain merchant or traveller information.
    const safe = error instanceof Error && /^[\u3400-\u9fff A-Za-z]+$/.test(error.message) && error.message.length <= 80;
    console.error(safe ? error.message : '核对未完成，请检查文件格式、输出路径和只读配置');
    process.exitCode = 1;
  });
}
