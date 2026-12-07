import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type DatabaseSync } from 'node:sqlite';
import { CatalogService, chinaDate } from './catalog.service.js';

export const documentTypes = ['CN_ID', 'HK_ID', 'MO_ID', 'TW_ID', 'PASSPORT'] as const;
export interface Traveller {
  id: string;
  version: number;
  name: string;
  documentType: typeof documentTypes[number];
  documentNumber: string;
  birthDate: string;
  isSelf: boolean;
  phone?: string;
  gender?: string;
  passportIssuingCountry?: string;
  passportExpiryDate?: string;
}
export interface PassengerReference { id: string; version: number }

export function maskedTraveller(person: Traveller) {
  return { ...person, documentNumber: '', documentNumberMasked: `****${person.documentNumber.slice(-4)}` };
}

export function ticketPassenger({ phone, gender, ...passenger }: Traveller) {
  return passenger;
}

export function profileContact(data: Record<string, unknown>, before?: Traveller) {
  const phone = data.phone === undefined ? before?.phone : data.phone;
  const initialGender = !before && data.bindExisting === true && data.isSelf === true ? 'M' : undefined;
  const gender = data.gender === undefined ? before?.gender ?? initialGender : data.gender;
  if (phone !== undefined && (typeof phone !== 'string' || (phone && !/^1[3-9]\d{9}$/.test(phone)))) {
    throw new BadRequestException('请输入有效的手机号');
  }
  if (gender !== undefined && gender !== '' && gender !== 'M' && gender !== 'F') {
    throw new BadRequestException('请选择有效的性别');
  }
  if (data.isDefaultContact !== undefined && typeof data.isDefaultContact !== 'boolean') {
    throw new BadRequestException('默认联系人设置无效');
  }
  return { ...(phone ? { phone } : {}), ...(gender ? { gender } : {}) };
}

// Explicit first-time binding from checkout may reuse the same saved passenger.
export function bindingMatch(people: Traveller[], data: Record<string, unknown>, locked: boolean) {
  if (data.bindExisting !== true || data.isSelf !== true || people.some(person => person.isSelf)) return;
  if (locked) throw new ConflictException('本人资料暂不可修改');
  const fields = normalizePassenger(data);
  const match = people.find(person => person.documentType === fields.documentType && person.documentNumber === fields.documentNumber);
  if (match && (match.name !== fields.name || match.birthDate !== fields.birthDate)) {
    throw new ConflictException('请核对已保存乘客的姓名和证件信息');
  }
  return match;
}

export function travellerForRemoval(people: Traveller[], id: string, version: unknown, selfLocked: boolean) {
  const person = people.find(item => item.id === id);
  if (!person) throw new NotFoundException('乘客不存在或无权访问');
  if (version !== person.version) throw new ConflictException('资料已更新，请刷新后重试');
  if (person.isSelf && selfLocked) throw new ConflictException('本人资料暂不可删除');
  return person;
}

function requiredText(value: unknown, label: string, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new BadRequestException(`请填写有效的${label}`);
  }
  return value.trim();
}

function birthDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value))
    || new Date(value).toISOString().slice(0, 10) !== value || value < '0001-01-01' || value > chinaDate()) {
    throw new BadRequestException('请填写有效且不晚于今天的出生日期');
  }
  return value;
}

// Shared by profile entry and order-specific correction; this is format checking,
// not proof of identity. The caller retains the original passenger ID/isSelf.
export function normalizePassenger(data: Record<string, unknown>, before?: Traveller) {
  const name = requiredText(data.name, '姓名', 40);
  if (!documentTypes.includes(data.documentType as Traveller['documentType'])) throw new BadRequestException('请选择支持的证件类型');
  const documentType = data.documentType as Traveller['documentType'];
  const keepNumber = before && before.documentType === documentType && data.documentNumber === '';
  const documentNumber = keepNumber ? before.documentNumber : requiredText(data.documentNumber, '证件号码', 40).toUpperCase();
  if (!/^[A-Z0-9()（）-]+$/.test(documentNumber)) throw new BadRequestException('证件号码仅支持字母、数字、括号和连字符');
  let date: string;
  if (documentType === 'CN_ID') {
    if (!/^\d{17}[\dX]$/.test(documentNumber)) throw new BadRequestException('居民身份证须为 18 位，末位可为 X');
    date = birthDate(`${documentNumber.slice(6,10)}-${documentNumber.slice(10,12)}-${documentNumber.slice(12,14)}`);
  } else date = birthDate(data.birthDate);
  return {name, documentType, documentNumber, birthDate:date};
}

export function normalizePassportDetails(
  data: Record<string, unknown>,
  passenger: ReturnType<typeof normalizePassenger>,
  before?: Traveller,
) {
  const details: Pick<Traveller, 'passportIssuingCountry' | 'passportExpiryDate'> = {};
  if (passenger.documentType !== 'PASSPORT') return details;
  // Old clients may omit these optional fields. Preserve them only for the same document.
  const previous = before?.documentType === 'PASSPORT'
    && before.documentNumber === passenger.documentNumber ? before : undefined;
  const country = data.passportIssuingCountry === undefined
    ? previous?.passportIssuingCountry : data.passportIssuingCountry;
  const expiry = data.passportExpiryDate === undefined
    ? previous?.passportExpiryDate : data.passportExpiryDate;
  if (country !== undefined) {
    if (typeof country !== 'string' || country.trim().length > 60 || /[\u0000-\u001f\u007f]/.test(country)) {
      throw new BadRequestException('签发国家或地区请填写60字以内的文字');
    }
    if (country.trim()) details.passportIssuingCountry = country.trim();
  }
  if (expiry !== undefined && expiry !== '') {
    if (typeof expiry !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(expiry)
      || !Number.isFinite(Date.parse(expiry)) || new Date(expiry).toISOString().slice(0, 10) !== expiry
      || expiry < passenger.birthDate) {
      throw new BadRequestException('请填写有效的护照到期日期，且不得早于出生日期');
    }
    // Expiry is informational in this batch; booking eligibility is unchanged.
    details.passportExpiryDate = expiry;
  }
  return details;
}

@Injectable()
export class TravellersService {
  constructor(@Inject(CatalogService) private readonly catalog: CatalogService) {}

  private all(db: DatabaseSync, ownerId: string): Traveller[] {
    return db.prepare('SELECT body FROM travellers WHERE owner_id = ? ORDER BY is_self DESC, rowid').all(ownerId)
      .map(row => JSON.parse(String(row.body)) as Traveller);
  }

  private selfLocked(db: DatabaseSync, ownerId: string) {
    // Only a verified unpaid close WITH released inventory unlocks binding edits.
    return !!db.prepare(`SELECT 1 FROM bus_orders WHERE owner_id = ? AND NOT (
      COALESCE(json_extract(body,'$.status'),'') IN ('CANCELLED','EXPIRED') AND
      COALESCE(json_extract(body,'$.paymentStatus'),'') = 'CLOSED' AND
      COALESCE(json_extract(body,'$.inventoryStatus'),'') = 'RELEASED') LIMIT 1`).get(ownerId);
  }

  private defaultId(db: DatabaseSync, ownerId: string) {
    const last = db.prepare(`SELECT traveller_id, action FROM traveller_events
      WHERE actor_id = ? AND action IN ('DEFAULT_SET', 'DEFAULT_CLEAR') ORDER BY seq DESC LIMIT 1`).get(ownerId);
    return last?.action === 'DEFAULT_SET' ? last.traveller_id : undefined;
  }

  list(ownerId: string) {
    return this.catalog.transaction(db => {
      const defaultId = this.defaultId(db, ownerId);
      return {
        travellers: this.all(db, ownerId).map(person => ({
          ...maskedTraveller(person), isDefaultContact: person.id === defaultId,
          editable: !person.isSelf || !this.selfLocked(db, ownerId),
        })),
        dataMode: 'local-persisted-demo',
      };
    });
  }

  remove(ownerId: string, id: string, version: unknown) {
    return this.catalog.transaction(db => {
      const person = travellerForRemoval(this.all(db, ownerId), id, version, this.selfLocked(db, ownerId));
      db.prepare('DELETE FROM travellers WHERE owner_id = ? AND id = ?').run(ownerId, id);
      db.prepare(`INSERT INTO traveller_events(traveller_id, actor_id, action, version, created_at)
        VALUES (?, ?, 'DELETED', ?, ?)`).run(id, ownerId, person.version + 1, new Date().toISOString());
      return { removed: true };
    });
  }

  save(ownerId: string, id: string | undefined, input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('请填写乘客资料');
    const data = input as Record<string, unknown>;
    return this.catalog.transaction(db => {
      const people = this.all(db, ownerId);
      const binding = !id && bindingMatch(people, data, this.selfLocked(db, ownerId));
      const before = id ? people.find(person => person.id === id) : binding || undefined;
      if (id && !before) throw new NotFoundException('乘客不存在或无权访问');
      if (before && !binding && data.version !== before.version) throw new ConflictException('资料已更新，请刷新后重试');
      if (before?.isSelf && this.selfLocked(db, ownerId)) throw new ConflictException('存在未完成订单，本人资料暂不可修改，请联系客服');
      if (typeof data.isSelf !== 'boolean') throw new BadRequestException('请选择本人或同行乘客');
      if (before && !binding && data.isSelf !== before.isSelf) throw new BadRequestException('已保存资料的本人身份不可切换');
      if (!before && data.isSelf && people.some(person => person.isSelf)) throw new ConflictException('本人资料已绑定，请编辑原记录');
      const normalized = normalizePassenger(data, before);
      const { documentType, documentNumber } = normalized;
      const passportDetails = normalizePassportDetails(data, normalized, before);
      if (people.some(person => person.id !== before?.id && person.documentType === documentType && person.documentNumber === documentNumber)) {
        throw new ConflictException('该证件已保存，请使用已有乘客');
      }
      const person: Traveller = {
        ...normalized, ...passportDetails, ...profileContact(data, before),
        id: before?.id || randomUUID(), version: (before?.version || 0) + 1, isSelf: data.isSelf,
      };
      db.prepare('INSERT INTO travellers(id,owner_id,is_self,body) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET is_self=excluded.is_self, body=excluded.body').run(person.id, ownerId, Number(person.isSelf), JSON.stringify(person));
      db.prepare('INSERT INTO traveller_events(traveller_id,actor_id,action,version,created_at) VALUES(?,?,?,?,?)')
        .run(person.id, ownerId, before ? 'UPDATED' : 'CREATED', person.version, new Date().toISOString());
      const wasDefault = this.defaultId(db, ownerId) === person.id;
      const selected = data.isDefaultContact === undefined ? wasDefault : data.isDefaultContact === true;
      if (selected !== wasDefault) {
        db.prepare(`INSERT INTO traveller_events(traveller_id, actor_id, action, version, created_at)
          VALUES (?, ?, ?, ?, ?)`).run(person.id, ownerId, selected ? 'DEFAULT_SET' : 'DEFAULT_CLEAR', person.version, new Date().toISOString());
      }
      return { ...maskedTraveller(person), isDefaultContact: selected };
    });
  }

  resolveForOrder(db: DatabaseSync, ownerId: string, refs: PassengerReference[]) {
    const people = this.all(db, ownerId);
    const self = people.find(person => person.isSelf);
    if (!self) throw new ConflictException('请先在本人资料中完成绑定');
    const passengers = refs.map(ref => {
      const person = people.find(item => item.id === ref.id);
      if (!person) throw new BadRequestException('选择的乘客不存在或无权使用');
      if (person.version !== ref.version) throw new ConflictException('乘客资料已更新，请重新选择并核对');
      return ticketPassenger(person);
    });
    if (!passengers.some(person => person.id === self.id)) throw new BadRequestException('下单人本人须同行，请选择本人乘客');
    return passengers;
  }
}
