import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { accountProfile } from './account-profile.js';
import type { Identity } from './access.js';
import { maskName } from './admin-business-policy.js';
import { object, uuid } from './admin-http.js';
import { readableAccountPhone, sealAccountPhone } from './account-phone-crypto.js';
import { travellerKeyConfigured } from './traveller-crypto.js';
import type { Traveller } from './travellers.service.js';
import type { orderView } from './cloud-ticketing-summary-port.js';
export { orderView } from './cloud-ticketing-summary-port.js';

const mainland = /^1[3-9]\d{9}$/;
export const maskedPhone = (phone?: string) => phone && mainland.test(phone) ? phone.slice(0, 3) + '****' + phone.slice(-4) : '';
export function safeLabel(value: string, people: Traveller[]) {
  let result = value;
  for (const person of people) {
    for (const secret of [person.documentNumber, person.phone, person.name]) {
      if (secret) result = result.replaceAll(secret, secret === person.name ? maskName(secret) : '****');
    }
  }
  // Treat adjacent number groups as one sensitive span, including an ID's final X.
  return result.replace(/\d(?:[\s-]*\d){10,}(?:[\s-]*[Xx])?/g, '****');
}

export function cleanText(input: unknown, max = 200) {
  if (typeof input !== 'string' || !input.trim() || [...input].length > max || /\p{Cc}/u.test(input)) {
    throw new BadRequestException('请输入有效内容，不能包含控制字符');
  }
  return input.trim();
}

export function filters(query: unknown) {
  const input = object(query, [], ['q', 'cursor', 'phoneBound', 'status', 'role']);
  const { status, phoneBound, role } = input;
  if (status !== undefined && status !== 'ENABLED' && status !== 'DISABLED'
    || phoneBound !== undefined && phoneBound !== 'BOUND' && phoneBound !== 'UNBOUND'
    || role !== undefined && role !== 'DRIVER' && role !== 'PASSENGER') {
    throw new BadRequestException('筛选条件无效');
  }
  const q = input.q === undefined ? '' : cleanText(input.q, 80).toLowerCase();
  const cursor = input.cursor === undefined ? '' : uuid(input.cursor).toLowerCase();
  const id = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(q) ? q : '';
  const orderId = /^(?:la)?[a-f0-9]{32}$/.test(q)
    ? q.slice(-32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : '';
  return { q, cursor, id, orderId, status, phoneBound, role };
}

export function accountFilterConditions(f: ReturnType<typeof filters>): string[] {
  const where: string[] = [];
  if (f.status) where.push(`JSON_EXTRACT(identity,'$.enabled')=${f.status === 'ENABLED' ? 'true' : 'false'}`);
  if (f.phoneBound) {
    where.push(`JSON_CONTAINS_PATH(identity,'one','$.userProfile.encryptedPhone')=${f.phoneBound === 'BOUND' ? 1 : 0}`);
  }
  if (f.role) {
    where.push(`JSON_CONTAINS(identity,'"DRIVER"','$.roles')=${f.role === 'DRIVER' ? 1 : 0}`);
  }
  return where;
}

export function contact(appid: string, user: Identity) {
  const profile = accountProfile(user.userProfile);
  const hasBoundPhone = Object.hasOwn(user.userProfile ?? {}, 'encryptedPhone');
  const phone = readableAccountPhone(profile.encryptedPhone, appid, user.id);
  return { profile, phone, hasBoundPhone };
}

export function editProfile(appid: string, user: Identity, body: Record<string, unknown>) {
  const previous = accountProfile(user.userProfile);
  if (!Number.isSafeInteger(body.version) || Number(body.version) < 0) throw new BadRequestException('资料版本无效');
  if (body.version !== previous.version) throw new ConflictException('资料已更新，请刷新后重试');
  const action = body.phoneAction === undefined ? 'KEEP' : body.phoneAction;
  if (action !== 'SET' && action !== 'KEEP' && action !== 'UNBIND'
    || action !== 'SET' && body.phone !== undefined || action === 'KEEP' && body.nickname === undefined) {
    throw new BadRequestException('请选择有效的资料变更');
  }
  const next = { ...user.userProfile, ...previous, version: previous.version + 1 };
  if (body.nickname !== undefined) next.nickname = cleanText(body.nickname, 32);
  if (action === 'UNBIND') delete next.encryptedPhone;
  if (action === 'SET') {
    if (typeof body.phone !== 'string' || !mainland.test(body.phone)) throw new BadRequestException('请输入11位大陆手机号');
    if (!travellerKeyConfigured()) throw new ServiceUnavailableException('联系方式暂不可用');
    next.encryptedPhone = sealAccountPhone(body.phone, appid, user.id);
  }
  return next;
}

export function matches(q: string, appid: string, user: Identity, people: Traveller[]) {
  const { profile, phone } = contact(appid, user);
  const byPhone = (value?: string) => !!value && (mainland.test(q) && value === q || /^\d{4}$/.test(q) && value.endsWith(q));
  return profile.nickname.toLowerCase().includes(q) || byPhone(phone)
    || people.some(person => person.name.toLowerCase().includes(q) || byPhone(person.phone));
}

// Nicknames and names are free text. A pasted document number still belongs behind the document mask.
function displayName(value: string, people: Traveller[]) {
  let result = value.replace(/\d{17}[\dXx]/g, '****');
  for (const person of people) {
    if (person.documentNumber) result = result.replaceAll(person.documentNumber, '****');
  }
  return result;
}

export function userView(appid: string, user: Identity, people: Traveller[], linked: boolean, updated: Date) {
  const { profile, phone, hasBoundPhone } = contact(appid, user);
  const self = people.find(person => person.isSelf);
  return {
    id: user.id, nickname: displayName(profile.nickname, people), avatarUrl: profile.avatarUrl,
    realName: self ? displayName(self.name, people) : '', realNameMasked: self ? maskName(self.name) : '',
    hasBoundPhone, phone, phoneMasked: maskedPhone(phone),
    isDriver: user.roles.includes('DRIVER'),
    enabled: user.enabled, roles: user.roles, isStaffLinked: linked, updatedAt: new Date(updated).toISOString(),
  };
}

export function travellerView(person: Traveller, locked: boolean, identityState?: string) {
  return {
    id: person.id, isSelf: person.isSelf, name: displayName(person.name, [person]), nameMasked: maskName(person.name),
    phone: person.phone ?? '', documentType: person.documentType,
    documentNumberMasked: '****' + person.documentNumber.slice(-4), phoneMasked: maskedPhone(person.phone),
    birthDate: person.birthDate, identityState, locked: person.isSelf && locked,
  };
}

export function totals(orders: ReturnType<typeof orderView>[]) {
  const paid = orders.filter(o => o.paymentStatus === 'PAID' || o.paymentStatus === 'REFUNDED');
  return {
    orderCount: orders.length, paidOrderCount: paid.length,
    paidFen: paid.reduce((sum, o) => sum + o.amountDueFen, 0),
    refundedFen: orders.reduce((sum, o) => sum + o.refundedFen, 0),
    lastOrderAt: orders[0]?.createdAt ?? null,
  };
}
