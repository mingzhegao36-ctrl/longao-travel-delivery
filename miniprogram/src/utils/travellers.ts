export const documentOptions = [
  { key: 'CN_ID', label: '居民身份证' },
  { key: 'HK_ID', label: '香港身份证' },
  { key: 'MO_ID', label: '澳门身份证' },
  { key: 'TW_ID', label: '台湾身份证' },
  { key: 'PASSPORT', label: '护照' },
];

export interface Traveller {
  id: string;
  version: number;
  name: string;
  documentType: string;
  documentNumberMasked: string;
  birthDate: string;
  isSelf: boolean;
  editable: boolean;
  identityState?: string;
  phone?: string;
  gender?: string;
  isDefaultContact?: boolean;
  passportIssuingCountry?: string;
  passportExpiryDate?: string;
}

export function passportFieldErrors(form: {
  documentType: string; passportIssuingCountry: string; passportExpiryDate: string; birthDate: string;
}) {
  const errors = { country: '', expiry: '' };
  if (form.documentType !== 'PASSPORT') return errors;
  if (form.passportIssuingCountry.trim().length > 60 || /[\u0000-\u001f\u007f]/.test(form.passportIssuingCountry)) {
    errors.country = '签发国家或地区请填写60字以内的文字';
  }
  const expiry = form.passportExpiryDate;
  if (expiry && (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || !Number.isFinite(Date.parse(expiry))
    || new Date(expiry).toISOString().slice(0, 10) !== expiry || expiry < form.birthDate)) {
    errors.expiry = '请核对到期日期，不得早于出生日期';
  }
  return errors;
}

export function documentLabel(key: string) {
  return documentOptions.find(option => option.key === key)?.label || '证件';
}

function identityAnniversary(date: string, years: number) {
  const year = Number(date.slice(0, 4)) + years;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return String(year).padStart(4, '0') + (date.slice(4) === '-02-29' && !leap ? '-02-28' : date.slice(4));
}

export function identityAgeHint(birthDate: string, now = Date.now()) {
  const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  let age = Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4));
  if (today < identityAnniversary(birthDate, age)) age--;
  const ticket = today <= identityAnniversary(birthDate, 3) ? '儿童半价' : '成人票';
  return { age, ticket, hint: age + '周岁 · ' + ticket };
}

export function cnIdentityDetails(raw: string, now = Date.now()) {
  const number = raw.trim().toUpperCase();
  const invalid = (error: string) => ({ error, birthDate: '', gender: '', hint: '' });
  if (!/^\d{17}[\dX]$/.test(number)) return invalid('居民身份证须为18位，末位可为X');
  const birthDate = number.slice(6, 10) + '-' + number.slice(10, 12) + '-' + number.slice(12, 14);
  const date = Date.parse(birthDate);
  const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== birthDate
    || birthDate < '0001-01-01' || birthDate > today) {
    return invalid('身份证出生日期无效');
  }
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const sum = weights.reduce((total, weight, index) => total + Number(number[index]) * weight, 0);
  if ('10X98765432'[sum % 11] !== number[17]) return invalid('身份证校验码不正确，请核对号码');
  return {
    error: '', birthDate, gender: Number(number[16]) % 2 ? 'M' : 'F',
    hint: identityAgeHint(birthDate, now).hint,
  };
}


export function identityFormPreview(
  form: { documentType: string; documentNumber: string; id: string; birthDate: string },
  genderChosen: boolean,
): { identityError: string; identityHint: string; 'form.birthDate'?: string; 'form.gender'?: string } {
  if (form.documentType !== 'CN_ID' || (!form.documentNumber.trim() && form.id)) {
    return { identityError: '', identityHint: form.documentType === 'CN_ID' && form.birthDate
      ? identityAgeHint(form.birthDate).hint : '' };
  }
  const details = cnIdentityDetails(form.documentNumber);
  return {
    identityError: details.error, identityHint: details.hint,
    ...(!details.error ? { 'form.birthDate': details.birthDate } : {}),
    ...(!details.error && !genderChosen ? { 'form.gender': details.gender } : {}),
  };
}

export function identitySaveNeedsConsent(
  form: { documentType: string; name: string; documentNumber: string },
  original: Traveller | undefined, enabled: boolean,
) {
  return enabled && form.documentType === 'CN_ID'
    && (!original || original.identityState !== 'MATCHED'
      || original.name !== form.name.trim() || !!form.documentNumber.trim());
}
