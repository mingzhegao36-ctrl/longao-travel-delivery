import type { PhoneEvent } from './phone-fill';
interface BookingContact {
  _contactEdited: boolean;
  data: {
    local: boolean;
    busy: boolean;
    successId: string;
  };
  setData(value: {
    contactName?: string;
    contactPhone: string;
    acknowledged: boolean;
  }): void;
}
export function demoBookingContact(host: BookingContact) {
  if (!host.data.local || host.data.busy || host.data.successId)
    return;
  host._contactEdited = true;
  host.setData({ contactName: '演示联系人', contactPhone: '138' + '0'.repeat(8), acknowledged: false });
}
export function fillBookingPhone(host: BookingContact, event: PhoneEvent) {
  if (host.data.busy || host.data.successId || !/^1[3-9]\d{9}$/.test(event.detail.phone || ''))
    return;
  host._contactEdited = true;
  host.setData({ contactPhone: event.detail.phone!, acknowledged: false });
}

export function bookingContact(travellers: { isDefaultContact?: boolean; isSelf: boolean; name: string; phone?: string }[]) {
  const person = travellers.find(item => item.isDefaultContact) ?? travellers.find(item => item.isSelf);
  return { contactName: person?.name || '', contactPhone: /^1[3-9]\d{9}$/.test(person?.phone || '') ? person!.phone! : '' };
}
export function bookingMissing(data: {
  hasSelf: boolean; acknowledged: boolean; contactName: string; contactPhone: string;
}, selected: { isSelf: boolean }[]) {
  if (!data.hasSelf || !selected.some(person => person.isSelf)) return '请先绑定本人资料，并选择本人同行';
  if (selected.length > 5) return '每笔订单最多选择 5 位乘车人';
  if (!data.contactName.trim() || data.contactName.trim().length > 40 || !/^1[3-9]\d{9}$/.test(data.contactPhone.trim())) {
    return '请填写联系人姓名和有效的 11 位手机号码';
  }
  return data.acknowledged ? '' : '请先勾选并确认下方订单信息';
}
