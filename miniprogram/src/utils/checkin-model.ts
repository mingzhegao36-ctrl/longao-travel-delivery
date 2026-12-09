import { chinaTime } from './bus-orders';
import { checkinData, clearedCheckinNotice, eventView, type Board, type Pending, type Preview, type Receipt, type CheckinEvent } from './checkin';

type CheckinState = ReturnType<typeof checkinData>;
export interface ScanSession {
  epoch: number;
  token: string;
  tripId: string;
  stationId: string;
  result?: string;
  failed?: boolean;
  processed?: boolean;
  returned?: boolean;
}

export function hiddenView() {
  return {
    ...clearedCheckinNotice,
    board: null, trip: null, preview: null, receipt: null, history: [], events: [],
    stationChoices: [], tripLabels: [], reason: '', planReason: '', inputCode: '',
    pending: null, busy: false, loading: false,
  };
}

export function loadingView(started: string) {
  return {
    ...clearedCheckinNotice,
    loading: true, error: '', needsLogin: !started, board: null, trip: null,
    preview: null, receipt: null, history: [], events: [], inputCode: '', pending: null,
  };
}

export function boardView(board: Board, saved: Pending | undefined, selectedId?: string) {
  const pending = saved && typeof saved.tripId === 'string' && typeof saved.requestKey === 'string' ? saved : null;
  return {
    board, pending, personIndex: 0, planUncertain: false,
    tripIndex: Math.max(0, board.trips.findIndex(t => t.id === selectedId)),
    tripLabels: board.trips.map(t => [t.stops[0]?.departureAt && chinaTime(t.stops[0].departureAt), t.routeName,
      board.manage ? '版本' + t.planVersion : ''].filter(Boolean).join(' · ')),
  };
}

export function tripView(board: Board | null, tripIndex: number) {
  const trip = board?.trips[tripIndex] || null;
  const drivers = board?.drivers || [];
  const departure = trip?.stops[0]?.departureAt ? chinaTime(trip.stops[0].departureAt) : '';
  return {
    ...clearedCheckinNotice,
    trip, stationIndex: 0, preview: null, receipt: null, history: [], events: [], eventCount: 0,
    inputCode: '', planReason: '', reason: '', scanStatus: '',
    departureDate: departure.slice(0, 10), departureTime: departure.slice(11, 16),
    driverIndex: Math.max(0, drivers.findIndex(d => d.driverId === trip?.driverId && d.merchantId === trip?.merchantId)),
    stationChoices: (trip?.stops || []).map(s => ({
      id: s.stationId, name: s.name, checked: false
    })),
  };
}

export function planCommand(data: CheckinState) {
  const { board, trip } = data;
  if (data.busy || data.pending || data.planUncertain || !board?.manage || board.dataMode !== 'mysql-checkin' || !trip?.canPlan) {
    return null;
  }
  const driver = board.drivers?.[data.driverIndex];
  if (!driver || !data.planReason.trim()) return { error: '请选择有效司机与承运商家，并填写安排说明。' } as const;
  return { tripId: trip.id, body: {
    version: trip.planVersion, tripVersion: trip.tripVersion, catalogToken: trip.catalogToken,
    driverId: driver.driverId, merchantId: driver.merchantId, reason: data.planReason,
  } };
}

export function grantCommand(data: CheckinState, dataset: Record<string, unknown>) {
  const { board, trip } = data;
  if (data.busy || data.planUncertain || !board?.manage || !trip)
    return null;
  const revoking = dataset.user !== undefined;
  if (!revoking && board.dataMode === 'mysql-checkin' && !trip.planReady)
    return null;
  const person = revoking
    ? {
      id: String(dataset.user), role: String(dataset.role)
    }
    : board.people[data.personIndex];
  if (!person)
    return null;
  const before = trip.grants.find(g => g.userId === person.id && g.role === person.role);
  return { tripId: trip.id, body: {
    userId: person.id, role: person.role, version: before?.version || 0,
    planVersion: trip.planVersion, enabled: !revoking,
    stationIds: data.stationChoices.filter(s => s.checked).map(s => s.id), reason: data.reason,
  } };
}

export function scanIssue(failed: boolean | undefined, code: string | undefined) {
  if (failed) return { error: '扫码未完成，可重新扫描。', scanStatus: '扫码已取消或未识别成功。' };
  if (!code?.trim()) return { error: '没有识别到车票内容，请重新扫描测试票二维码。', scanStatus: '扫码结果为空。' };
  return null;
}

export function inspectErrorView(reason: string) {
  if (reason.startsWith('该票已核销') || reason.startsWith('该测试票已核销')) {
    return { alreadyCheckedIn: true, alreadyCheckedNote: reason, error: '', scanStatus: '' };
  }
  return { ...clearedCheckinNotice, error: reason };
}

export function checkinField(data: {busy: boolean; local: boolean}, key: unknown, value: string) {
  if (!data.busy && (key === 'reason' || key === 'planReason' || (key === 'inputCode' && data.local))) {
    return { [key]: value };
  }
  return undefined;
}

export function previewView(preview: Preview) {
  return {
    ...clearedCheckinNotice,
    preview: { ...preview, departureAt: chinaTime(preview.departureAt) },
    inputCode: '', scanStatus: '验票成功，请点击下方“确认登乘核销”。',
  };
}

export function receiptView(receipt: Receipt) {
  return { ...receipt, checkedAt: chinaTime(receipt.checkedAt) };
}

export function recoveryView(receipt: Receipt | null) {
  return {
    ...clearedCheckinNotice,
    pending: null, preview: null, receipt: receipt ? receiptView(receipt) : null,
    error: receipt ? '' : '未查到成功记录，请重新扫码核对；系统会拦截已核销票。',
  };
}

export function historyView(receipts: Receipt[], events: CheckinEvent[], board: Board | null) {
  return { history: receipts.map(receiptView), events: events.map(e => eventView(e, board)), eventCount: events.length };
}

export function assignmentError(kind: 'plan' | 'grant', reason: string) {
  return kind === 'plan'
    ? { error: reason + '；请刷新并核对安排结果后再操作。', planUncertain: true }
    : { error: reason + '；可刷新核对现有授权，勿直接覆盖新版本。' };
}

export function selectedStations(choices: CheckinState['stationChoices'], ids: string[]) {
  return choices.map(station => ({ ...station, checked: ids.includes(station.id) }));
}

export function scanContextMatches(scan: ScanSession, data: CheckinState, epoch: number, token: string) {
  return scan.epoch === epoch && scan.token === token && scan.tripId === data.trip?.id
    && scan.stationId === data.trip.stops[data.stationIndex]?.stationId;
}

export function pickerChange(data: CheckinState, field: unknown, value: unknown) {
  if (data.busy || data.pending || data.planUncertain) return null;
  const key = String(field);
  if (!['tripIndex', 'personIndex', 'stationIndex', 'driverIndex'].includes(key)) return null;
  return { key, patch: { ...clearedCheckinNotice, [key]: Number(value), preview: null, receipt: null, inputCode: '', error: '', scanStatus: '' } };
}

export function inspectionTarget(data: CheckinState) {
  if (data.busy || data.pending || !data.trip?.canCheckIn) return null;
  const station = data.trip.stops[data.stationIndex];
  return station ? { tripId: data.trip.id, stationId: station.stationId } : null;
}
