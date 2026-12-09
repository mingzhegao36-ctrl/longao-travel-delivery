export interface IdentityStatus {
  id: string;
  version: number;
  state: string;
  retryUnknown: boolean;
}

const labels: Record<string, string> = {
  UNVERIFIED: '尚未核验，请先核验再购票',
  PENDING: '核验处理中，请刷新状态',
  UNKNOWN: '核验结果未明，请先刷新状态',
  MATCHED: '姓名与身份证号已核验一致',
  MISMATCH: '姓名与身份证号不一致，请修改',
  INVALID: '证件信息未通过核验，请核对',
  UNAVAILABLE: '核验服务暂不可用，请稍后重试',
  ARREARS: '联网核验欠费，购票时需确认人工查验',
  EXPIRED: '核验已过期，请重新核验',
  UNSUPPORTED: '此证件尚未联网核验',
};

export function identityLabel(state: string, documentType?: string) {
  if (documentType === 'PASSPORT') return '护照暂未联网核验';
  return labels[state] || '核验状态暂不可用';
}

export function canVerify(state: string) {
  return ['UNVERIFIED', 'ARREARS', 'UNKNOWN', 'UNAVAILABLE', 'EXPIRED', 'MISMATCH', 'INVALID'].includes(state);
}
