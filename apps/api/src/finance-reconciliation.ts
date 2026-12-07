import {BadRequestException,ConflictException,NotFoundException} from '@nestjs/common';
import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';

interface Ledger {ref:string;orderId:string;kind:string;amountFen:number;currency:string;mode:string}
interface ImportedLine {localRef:string;externalRef:string;amountFen:number;currency:string}
interface ComparedLine extends ImportedLine {state:'MATCH'|'LOCAL_MISSING'|'AMOUNT_MISMATCH'|'CURRENCY_MISMATCH';local:Ledger|null;note?:string;notedBy?:string;notedAt?:string}
interface Report {id:string;source:string;version:number;mode:'MANUAL_UNVERIFIED';state:'OPEN'|'REVIEW_RECORDED';lines:ComparedLine[];createdBy:string;createdAt:string;reviewedBy?:string;reviewedAt?:string}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function label(value:unknown,name:string,max=120){if(typeof value!=='string'||!value.trim()||value.trim().length>max||/[\u0000-\u001f\u007f]/.test(value))throw new BadRequestException(name+'无效');return value.trim();}
export function ensureReconciliation(db:DatabaseSync){db.exec(`
 CREATE TABLE IF NOT EXISTS finance_imports(id TEXT PRIMARY KEY,content_hash TEXT NOT NULL UNIQUE,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS finance_import_refs(source TEXT NOT NULL,external_ref TEXT NOT NULL,report_id TEXT NOT NULL,PRIMARY KEY(source,external_ref));
 CREATE TABLE IF NOT EXISTS finance_import_requests(actor_id TEXT NOT NULL,request_key TEXT NOT NULL,payload_hash TEXT NOT NULL,report_id TEXT NOT NULL,PRIMARY KEY(actor_id,request_key));
 CREATE TABLE IF NOT EXISTS finance_import_events(seq INTEGER PRIMARY KEY,report_id TEXT NOT NULL,actor_id TEXT NOT NULL,action TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT NOT NULL);
 `);}
export function reconciliationLedger(db:DatabaseSync):Ledger[]{
 const rows:Ledger[]=db.prepare('SELECT * FROM payment_receipts ORDER BY rowid').all().map(r=>({ref:'BUS_PAY:'+r.payment_id,orderId:String(r.order_id),kind:'FARE',amountFen:Number(r.amount_fen),currency:String(r.currency),mode:String(r.mode)}));
 rows.push(...db.prepare('SELECT r.*,p.order_id,p.mode FROM refund_receipts r JOIN payment_receipts p ON p.payment_id=r.payment_id ORDER BY r.rowid').all().map(r=>({ref:'BUS_REFUND:'+r.refund_id,orderId:String(r.order_id),kind:'REFUND',amountFen:Number(r.amount_fen),currency:'CNY',mode:String(r.mode)})));
 if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='commerce_payments'").get())rows.push(...db.prepare('SELECT * FROM commerce_payments ORDER BY rowid').all().map(r=>({ref:'COMMERCE:'+r.id,orderId:String(r.order_id),kind:String(r.kind),amountFen:Number(r.amount_fen),currency:'CNY',mode:String(r.kind).startsWith('OFFLINE_')?'OFFLINE_RECORDED':'LOCAL_SIMULATION'})));
 if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='finance_payments'").get())rows.push(...db.prepare('SELECT * FROM finance_payments ORDER BY rowid').all().map(r=>({ref:'SETTLEMENT:'+r.statement_id,orderId:String(r.statement_id),kind:'MERCHANT_PAYMENT',amountFen:JSON.parse(String(r.body)).amountFen,currency:'CNY',mode:'OFFLINE_RECORDED'})));
 return rows;
}
function compare(lines:ImportedLine[],ledger:Ledger[]):ComparedLine[]{const map=new Map(ledger.map(r=>[r.ref,r]));return lines.map(r=>{const local=map.get(r.localRef)||null;return {...r,local,state:!local?'LOCAL_MISSING':local.currency!==r.currency?'CURRENCY_MISMATCH':local.amountFen!==r.amountFen?'AMOUNT_MISMATCH':'MATCH'};});}
function read(db:DatabaseSync,id:string):Report{const row=db.prepare('SELECT body FROM finance_imports WHERE id=?').get(id);if(!row)throw new NotFoundException('核对批次不存在');return JSON.parse(String(row.body));}
function audit(db:DatabaseSync,r:Report,actor:string,action:string){db.prepare('INSERT INTO finance_import_events(report_id,actor_id,action,body,created_at) VALUES(?,?,?,?,?)').run(r.id,actor,action,JSON.stringify(r),new Date().toISOString());}
export function reconciliationBoard(db:DatabaseSync){ensureReconciliation(db);const ledger=reconciliationLedger(db);return {ledger:ledger.slice(-500),ledgerTotal:ledger.length,imports:db.prepare('SELECT body FROM finance_imports ORDER BY rowid DESC LIMIT 50').all().map(r=>JSON.parse(String(r.body))),notice:'人工整理明细与本地流水比对；不证明银行或微信交易真实，不修改收退款或结算金额。列表最多展示最近500笔流水和50批，明细必须显式指定本地流水编号。未导入的流水不视为已对账。'};}
export function importReconciliation(db:DatabaseSync,actor:string,key:string,value:Record<string,unknown>){
 ensureReconciliation(db);const source=label(value.source,'来源及账期标识');
 if(typeof value.csv!=='string'||value.csv.length>60000)throw new BadRequestException('明细不得超过60000字符');
 const raw=value.csv.replace(/^\uFEFF/,'').trim().split(/\r?\n/);if(raw.shift()?.trim()!=='localRef,externalRef,amountFen,currency'||!raw.length||raw.length>200)throw new BadRequestException('请按模板导入1至200条明细');
 const lines=raw.map((line):ImportedLine=>{const parts=line.split(',');if(parts.length!==4||line.includes('"'))throw new BadRequestException('模板须为四列，不支持带逗号或引号的字段');const [localRef,externalRef,amount,currency]=parts.map(v=>v.trim());if(!/^(0|[1-9]\d{0,8})$/.test(amount)||!/^[A-Z]{3}$/.test(currency))throw new BadRequestException('金额须为非负整数分，币种须为三个大写字母');return {localRef:label(localRef,'本地流水编号'),externalRef:label(externalRef,'外部流水编号'),amountFen:Number(amount),currency};});
 if(new Set(lines.map(r=>r.externalRef)).size!==lines.length||new Set(lines.map(r=>r.localRef)).size!==lines.length)throw new BadRequestException('同一批次不能重复外部或本地流水编号');
 const contentHash=hash({source,lines}),previous=db.prepare('SELECT * FROM finance_import_requests WHERE actor_id=? AND request_key=?').get(actor,key);if(previous){if(previous.payload_hash!==contentHash)throw new ConflictException('请求标识已用于不同明细');return read(db,String(previous.report_id));}
 const old=db.prepare('SELECT id FROM finance_imports WHERE content_hash=?').get(contentHash);let report:Report;
 if(old)report=read(db,String(old.id));else{
  for(const line of lines)if(db.prepare('SELECT 1 FROM finance_import_refs WHERE source=? AND external_ref=?').get(source,line.externalRef))throw new ConflictException('该来源的外部流水已导入，请查看原批次并复核');
  report={id:randomUUID(),source,version:1,mode:'MANUAL_UNVERIFIED',state:'OPEN',lines:compare(lines,reconciliationLedger(db)),createdBy:actor,createdAt:new Date().toISOString()};
  db.prepare('INSERT INTO finance_imports VALUES(?,?,?)').run(report.id,contentHash,JSON.stringify(report));for(const line of lines)db.prepare('INSERT INTO finance_import_refs VALUES(?,?,?)').run(source,line.externalRef,report.id);audit(db,report,actor,'IMPORTED');
 }
 db.prepare('INSERT INTO finance_import_requests VALUES(?,?,?,?)').run(actor,key,contentHash,report.id);return report;
}
export function reviewReconciliation(db:DatabaseSync,actor:string,id:string,value:Record<string,unknown>){
 ensureReconciliation(db);const report=read(db,id);if(value.version!==report.version)throw new ConflictException('核对批次已变化，请刷新');
 if(value.action==='RECHECK'){
  const next=compare(report.lines.map(({localRef,externalRef,amountFen,currency})=>({localRef,externalRef,amountFen,currency})),reconciliationLedger(db));
  report.lines=next.map((line,i)=>hash({state:line.state,local:line.local})===hash({state:report.lines[i].state,local:report.lines[i].local})?{...line,note:report.lines[i].note,notedBy:report.lines[i].notedBy,notedAt:report.lines[i].notedAt}:line);report.state='OPEN';delete report.reviewedBy;delete report.reviewedAt;
 }else if(value.action==='NOTE'){
  if(report.state!=='OPEN')throw new ConflictException('请先重新核对再补记依据');const line=report.lines.find(r=>r.externalRef===value.externalRef);if(!line||line.state==='MATCH')throw new ConflictException('请选择有差异的明细');line.note=label(value.note,'核对依据与后续处理',1000);line.notedBy=actor;line.notedAt=new Date().toISOString();
 }else if(value.action==='RECORD_REVIEW'){
  if(report.state!=='OPEN'||report.lines.some(r=>r.state!=='MATCH'&&!r.note))throw new ConflictException('须逐条记录差异处理依据，不能直接抹平差额');const fresh=compare(report.lines.map(({localRef,externalRef,amountFen,currency})=>({localRef,externalRef,amountFen,currency})),reconciliationLedger(db));if(fresh.some((r,i)=>hash({state:r.state,local:r.local})!==hash({state:report.lines[i].state,local:report.lines[i].local})))throw new ConflictException('本地流水发生变化，请先重新核对');report.state='REVIEW_RECORDED';report.reviewedBy=actor;report.reviewedAt=new Date().toISOString();
 }else throw new BadRequestException('不支持的核对动作');
 report.version++;db.prepare('UPDATE finance_imports SET body=? WHERE id=?').run(JSON.stringify(report),id);audit(db,report,actor,String(value.action));return report;
}
