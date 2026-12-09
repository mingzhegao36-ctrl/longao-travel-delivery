import { message, request, token, openLogin, localPreview, ApiError } from '../../utils/session';
import { newRequestKey } from '../../utils/bus-orders';
import { refreshManualCount, storage, checkinData, clearedCheckinNotice, type Board, type Preview, type Receipt, type Pending, type CheckinEvent } from '../../utils/checkin';
import {
  boardView, tripView, grantCommand, planCommand, scanIssue, receiptView, previewView,
  recoveryView, historyView, hiddenView, loadingView, assignmentError, selectedStations, scanContextMatches,
  pickerChange, checkinField, inspectionTarget, inspectErrorView, type ScanSession,
} from '../../utils/checkin-model';
Page({
  epoch: 0,
  code: '',
  visible: true,
  scanSession: null as ScanSession | null,
  data: { ...checkinData(localPreview()), scanStatus: '', scanBuild: 'S3', departureDate: '', departureTime: '' },
  onShow() {
    this.visible = true;
    if (this.scanSession && this.scanSession.token === token()) {
      this.scanSession.returned = true;
      if (this.scanSession.processed) this.scanSession = null;
      else this.finishScan();
      return;
    }
    this.scanSession = null;
    void this.load();
  },
  onHide() {
    this.visible = false;
    // Native scanning can hide this page. Defer its result until the page returns.
    if (this.scanSession) return;
    this.epoch++;
    this.code = '';
    this.setData(hiddenView());
  },
  onUnload() {
    this.scanSession = null;
    this.onHide();
  },
  login() { openLogin(); },
  async load() {
    this.scanSession = null;
    const selectedId = this.data.trip?.id;
    const epoch = ++this.epoch, started = token();
    this.code = '';
    this.setData(loadingView(started));
    if (!started) {
      this.setData({ loading: false });
      return;
    }
    try {
      const board = await request<Board>('/checkin');
      if (epoch !== this.epoch || token() !== started) return;
      wx.setNavigationBarColor?.({ frontColor: '#000000', backgroundColor: '#FFFFFF' });
      wx.setNavigationBarTitle?.({ title: board.manage ? '班次核销授权' : '乘车核销' });
      const saved = wx.getStorageSync(storage(board.actorId, board.dataMode)) as Pending | undefined;
      this.setData(boardView(board, saved, selectedId));
      this.selectTrip();
    } catch (e) {
      if (epoch === this.epoch && (started === token() || !token())) {
        this.setData({ error: message(e), needsLogin: !token() });
      }
    } finally {
      if (epoch === this.epoch) this.setData({ loading: false });
    }
  },
  current(epoch: number, started: string) {
    return epoch === this.epoch && started === token();
  },
  selectTrip() {
    this.code = '';
    this.setData(tripView(this.data.board, this.data.tripIndex));
  },
  pick(e: WechatMiniprogram.PickerChange) {
    const change = pickerChange(this.data, e.currentTarget.dataset.key, e.detail.value);
    if (!change) return;
    this.epoch++;
    this.code = '';
    this.setData(change.patch);
    if (change.key === 'tripIndex') this.selectTrip();
  },
  stations(e: WechatMiniprogram.CheckboxGroupChange) {
    if (this.data.busy) return;
    this.setData({ stationChoices: selectedStations(this.data.stationChoices, e.detail.value) });
  },
  field(e: WechatMiniprogram.Input) {
    const patch = checkinField(this.data, e.currentTarget.dataset.key, e.detail.value);
    if (patch) this.setData(patch);
  },
  async savePlan() {
    const command = planCommand(this.data);
    if (!command) return;
    if (command.error) {
      this.setData({ error: command.error });
      return;
    }
    await this.submitAssignment('plan', () =>
      request(`/checkin/trips/${encodeURIComponent(command.tripId)}/plan`, 'POST', command.body));
  },
  async grant(e: WechatMiniprogram.BaseEvent) {
    const command = grantCommand(this.data, e.currentTarget.dataset);
    if (!command) return;
    await this.submitAssignment('grant', () =>
      request(`/checkin/trips/${encodeURIComponent(command.tripId)}/grants`, 'POST', command.body));
  },
  async submitAssignment(kind: 'plan' | 'grant', send: () => Promise<unknown>) {
    const epoch = this.epoch, started = token();
    this.setData({ busy: true, error: '' });
    try {
      await send();
      if (!this.current(epoch, started)) return;
      this.setData(kind === 'plan' ? { busy: false, planUncertain: true } : { busy: false });
      await this.load();
    } catch (e) {
      if (this.current(epoch, started)) this.setData(assignmentError(kind, message(e)));
    } finally {
      if (epoch === this.epoch) this.setData({ busy: false });
    }
  },
  scan() {
    if (this.scanSession?.processed) this.scanSession = null;
    if (!this.visible || this.scanSession) return;
    const target = inspectionTarget(this.data);
    if (!target) return;
    const scan: ScanSession = { epoch: this.epoch, token: token(), ...target };
    this.scanSession = scan;
    this.code = '';
    this.setData({ ...clearedCheckinNotice, busy: true, preview: null, receipt: null, error: '', scanStatus: '正在打开扫码器…' });
    wx.scanCode({
      scanType: ['qrCode'],
      success: r => {
        if (this.scanSession !== scan) return;
        scan.result = typeof r.result === 'string' ? r.result : '';
        this.setData({ scanStatus: '已收到扫码结果，正在核对车票…' });
        this.finishScan();
      },
      fail: () => {
        if (this.scanSession !== scan) return;
        scan.failed = true;
        this.finishScan();
      },
    });
  },
  finishScan() {
    const scan = this.scanSession;
    if (!scan || !this.visible || scan.processed) return;
    if (!scanContextMatches(scan, this.data, this.epoch, token())) {
      this.scanSession = null;
      this.setData({ busy: false, scanStatus: '扫码期间账号或班次发生变化，请刷新后重新扫码。' });
      return;
    }
    if (scan.result === undefined && !scan.failed) return;
    scan.processed = true;
    const code = scan.result;
    scan.result = undefined;
    if (scan.returned) this.scanSession = null;
    this.setData({ busy: false });
    const issue = scanIssue(scan.failed, code);
    if (issue) this.setData(issue);
    else if (code) void this.inspect(code);
  },
  manual() {
    if (this.data.local) void this.inspect(this.data.inputCode);
  },
  async inspect(code: string) {
    const target = inspectionTarget(this.data);
    if (!target) return;
    const epoch = ++this.epoch, started = token();
    this.code = '';
    this.setData({ ...clearedCheckinNotice, busy: true, error: '', preview: null, receipt: null, scanStatus: '正在向服务器验票…' });
    try {
      const preview = await request<Preview>(`/checkin/trips/${encodeURIComponent(target.tripId)}/inspect`, 'POST', {
        code, stationId: target.stationId,
      });
      if (!this.current(epoch, started)) return;
      this.code = code;
      this.setData(previewView(preview));
      wx.pageScrollTo?.({ selector: '#ticket-preview', duration: 200 });
    } catch (e) {
      if (this.current(epoch, started)) {
        const view = inspectErrorView(message(e));
        this.setData({ ...view, scanStatus: view.alreadyCheckedIn ? '' : '验票未通过' });
        wx.pageScrollTo?.({ selector: view.alreadyCheckedIn ? '#already-checked-in' : '#checkin-error', duration: 200 });
      }
    } finally {
      if (epoch === this.epoch) this.setData({ busy: false });
    }
  },
  async confirm(event?: {currentTarget?: {dataset?: {decision?: string}}}) {
    const { trip, preview, board } = this.data;
    if (this.data.busy || this.data.pending || !trip || !preview || !board || !this.code) return;
    const decision = event?.currentTarget?.dataset?.decision;
    if (preview.manualIdentityRequired && decision !== 'MATCH' && decision !== 'MISMATCH') return;
    this.scanSession = null;
    const station = trip.stops[this.data.stationIndex];
    if (!station) return;
    const pending = { tripId: trip.id, requestKey: newRequestKey() };
    const epoch = ++this.epoch, started = token(), key = storage(board.actorId, board.dataMode);
    wx.setStorageSync(key, pending);
    this.setData({ pending, busy: true, error: '' });
    try {
      const receipt = await request<Receipt>(`/checkin/trips/${encodeURIComponent(trip.id)}/confirm`, 'POST', {
        code: this.code, stationId: station.stationId, requestKey: pending.requestKey,
        grantVersion: preview.grantVersion, planVersion: preview.planVersion,
        ...(preview.manualIdentityRequired ? { manualDecision: decision } : {}),
      });
      if (!this.current(epoch, started)) return;
      wx.removeStorageSync(key);
      this.code = '';
      this.setData({ ...clearedCheckinNotice, pending: null, preview: null, receipt: receiptView(receipt) });
      wx.pageScrollTo?.({ selector: '#checkin-success', duration: 200 });
      await refreshManualCount(this, receipt, trip.id, epoch, started);
    } catch (e) {
      if (this.current(epoch, started)) {
        // Keep uncertain results recoverable.
        if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
          wx.removeStorageSync(key);
          this.code = '';
          this.setData({ pending: null, preview: null });
        }
        this.setData({ error: message(e) + (this.data.pending ? '；请先查询原核销结果。' : '') });
      }
    } finally {
      if (epoch === this.epoch) this.setData({ busy: false });
    }
  },
  async recover() {
    const { pending, board } = this.data;
    if (this.data.busy || !pending || !board) return;
    const epoch = ++this.epoch, started = token(), key = storage(board.actorId, board.dataMode);
    this.setData({ ...clearedCheckinNotice, busy: true, error: '' });
    try {
      const path = `/checkin/trips/${encodeURIComponent(pending.tripId)}/results/${encodeURIComponent(pending.requestKey)}`;
      const result = await request<{ receipt: Receipt | null }>(path);
      if (!this.current(epoch, started)) return;
      wx.removeStorageSync(key);
      this.code = '';
      this.setData(recoveryView(result.receipt));
      await refreshManualCount(this, result.receipt, pending.tripId, epoch, started);
    } catch (e) {
      if (this.current(epoch, started)) {
        this.setData({ error: message(e) + '；保留原请求标识，由管理员核对记录。' });
      }
    } finally {
      if (epoch === this.epoch) this.setData({ busy: false });
    }
  },
  async history() {
    if (this.data.busy || !this.data.trip) return;
    const id = this.data.trip.id, epoch = this.epoch, started = token();
    this.setData({ ...clearedCheckinNotice, busy: true, error: '', history: [], events: [], eventCount: 0 });
    try {
      const result = await request<{ receipts: Receipt[]; events: CheckinEvent[] }>(`/checkin/trips/${encodeURIComponent(id)}/history`);
      if (!this.current(epoch, started)) return;
      this.setData(historyView(result.receipts, result.events, this.data.board));
    } catch (e) {
      if (this.current(epoch, started)) this.setData({ error: message(e) });
    } finally {
      if (epoch === this.epoch) this.setData({ busy: false });
    }
  },
});
