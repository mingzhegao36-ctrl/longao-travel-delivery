import {BadRequestException,ConflictException,NotFoundException} from '@nestjs/common';
import {createHash,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import type {DatabaseSync} from 'node:sqlite';

const {PNG}=createRequire(import.meta.url)('pngjs') as {PNG:{sync:{read(b:Buffer):{width:number;height:number;data:Buffer};write(v:{width:number;height:number;data:Buffer}):Buffer}}};
export const evidenceLimit=1024*1024;
export type EvidenceStage='HANDOVER'|'RETURN'|'COMPLETION';
export interface EvidenceMeta {id:string;stage:EvidenceStage;digest:string;size:number;createdAt:string;actorId:string}
export function ensureEvidence(db:DatabaseSync){db.exec(`
 CREATE TABLE IF NOT EXISTS commerce_evidence(id TEXT PRIMARY KEY,order_id TEXT NOT NULL,stage TEXT NOT NULL,actor_id TEXT NOT NULL,request_key TEXT NOT NULL,payload_hash TEXT NOT NULL,body TEXT NOT NULL,bytes BLOB NOT NULL,UNIQUE(actor_id,request_key));
 CREATE TABLE IF NOT EXISTS commerce_evidence_access(seq INTEGER PRIMARY KEY,evidence_id TEXT NOT NULL,actor_id TEXT NOT NULL,created_at TEXT NOT NULL);
`);}
const digest=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
export function evidenceList(db:DatabaseSync,orderId:string):EvidenceMeta[]{ensureEvidence(db);return db.prepare('SELECT body FROM commerce_evidence WHERE order_id=? ORDER BY rowid').all(orderId).map(r=>JSON.parse(String(r.body)));}
export function saveEvidence(db:DatabaseSync,o:{id:string;kind:string;status:string;rentalReturn?:unknown},actorId:string,stage:unknown,requestKey:unknown,file?:{buffer:Buffer;mimetype:string}){
 ensureEvidence(db);
 if(!['HANDOVER','RETURN','COMPLETION'].includes(String(stage))||stage==='RETURN'&&o.kind!=='RENTAL'||stage==='COMPLETION'&&o.kind==='RENTAL')throw new BadRequestException('凭证阶段无效');
 if(typeof requestKey!=='string'||!/^[\w-]{16,80}$/.test(requestKey))throw new BadRequestException('提交标识无效');
 if(!file||!['image/png','application/octet-stream'].includes(file.mimetype)||!Buffer.isBuffer(file.buffer)||file.buffer.length>evidenceLimit||file.buffer.length<33)throw new BadRequestException('只接受不超过1MB的PNG照片');
 const b=file.buffer;if(b.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||b.toString('ascii',12,16)!=='IHDR')throw new BadRequestException('图片格式不正确');
 const width=b.readUInt32BE(16),height=b.readUInt32BE(20);if(width<1||height<1||width>1600||height>1600||width*height>2000000)throw new BadRequestException('图片尺寸超过限制');
 const payloadHash=digest(o.id+':'+String(stage)+':'+digest(b));
 const old=db.prepare('SELECT body,payload_hash FROM commerce_evidence WHERE actor_id=? AND request_key=?').get(actorId,requestKey);if(old){if(old.payload_hash!==payloadHash)throw new ConflictException('凭证提交标识已用于不同内容');return JSON.parse(String(old.body)) as EvidenceMeta;}
 if(stage==='HANDOVER'?o.status!=='BOOKED':o.status!=='IN_SERVICE'||!!o.rentalReturn)throw new ConflictException('请在登记交接或完成之前上传照片，已归档记录不能追加');
 if(evidenceList(db,o.id).filter(r=>r.stage===stage).length>=6)throw new ConflictException('每个阶段最多6张照片');
 let normalized:Buffer;try{const decoded=PNG.sync.read(b);normalized=PNG.sync.write({width:decoded.width,height:decoded.height,data:decoded.data});}catch{throw new BadRequestException('图片损坏或无法解码');}
 if(normalized.length>evidenceLimit)throw new BadRequestException('图片过大，请缩小后重试');
 const meta:EvidenceMeta={id:randomUUID(),stage:stage as EvidenceStage,digest:digest(normalized),size:normalized.length,createdAt:new Date().toISOString(),actorId};
 db.prepare('INSERT INTO commerce_evidence VALUES(?,?,?,?,?,?,?,?)').run(meta.id,o.id,stage as string,actorId,requestKey,payloadHash,JSON.stringify(meta),normalized);return meta;
}
export function readEvidence(db:DatabaseSync,orderId:string,id:string,actorId:string){ensureEvidence(db);const row=db.prepare('SELECT bytes FROM commerce_evidence WHERE id=? AND order_id=?').get(id,orderId);if(!row)throw new NotFoundException('凭证不存在');db.prepare('INSERT INTO commerce_evidence_access(evidence_id,actor_id,created_at) VALUES(?,?,?)').run(id,actorId,new Date().toISOString());return Buffer.from(row.bytes as Uint8Array);}
export const recordDigest=(v:unknown)=>digest(JSON.stringify(v));
