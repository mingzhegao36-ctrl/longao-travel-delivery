import { ApiError, localPreview, token, request, message, openLogin } from '../../utils/session';
import { newRequestKey } from '../../utils/bus-orders';
interface RecordItem {
  id: string;
  name?: string;
  subject?: string;
  state: string;
  discountFen?: number;
  expiresAt?: string;
}
interface Board { role: string; support: RecordItem[] }
interface Ticket {
  id: string; subject: string; state: string; version: number;
  replies: { kind: string; body: string; at: string }[];
}
interface Pending { path: string; body: Record<string, unknown> }
const pendingKey = (actorId: string) => 'longao.support.pending:' + actorId;
const labels: Record<string, string> = {
  PENDING: '待审核', APPROVED: '已通过', REJECTED: '未通过', SUSPENDED: '已停用',
  OPEN: '待回复', ANSWERED: '已回复', CLOSED: '已结束', USED: '已使用',
};
Page({
  _epoch: 0,
  data: {
    local: localPreview(), loading: false, needsLogin: false, error: '',
    rows: [] as { id: string; title: string; detail: string; status: string }[],
    next: '', actorId: '', busy: false, composing: false, subject: '', body: '',
    selected: null as Ticket | null, pending: null as Pending | null,
  },
  onShow() { void this.load(); },
  onHide() { this._epoch++; this.setData({ rows: [], selected: null, subject: '', body: '', pending: null, busy: false, composing: false, loading: false, error: '', needsLogin: false }); },
  onUnload() { this.onHide(); },
  login() { openLogin(); },
  async load() {
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({ rows: [], error: '', needsLogin: !startedToken, loading: false });
    if (!startedToken) return;
    this.setData({ loading: true });
    try {
      if (!this.data.local) {
        const result = await request<{ actorId: string; items: Ticket[]; next: string }>('/support');
        if (epoch !== this._epoch || token() !== startedToken) return;
        const pending = wx.getStorageSync(pendingKey(result.actorId)) as Pending | null;
        this.setData({ actorId: result.actorId, rows: result.items.map(item => ({ id: item.id, title: item.subject, detail: '', status: labels[item.state] || item.state })), next: result.next || '', pending: pending || null });
        return;
      }
      const board = await request<Board>('/operations');
      if (epoch !== this._epoch || token() !== startedToken) return;
      if (board.role !== 'USER') throw new Error('请使用用户身份查看');
      this.setData({ rows: board.support.map(item => ({
        id: item.id,
        title: item.name || item.subject || '问题反馈',
        detail: item.discountFen === undefined ? '' : '¥' + (item.discountFen / 100).toFixed(2),
        status: labels[item.state] || '待处理',
      })) });
    } catch (error) {
      if (epoch === this._epoch && token() === startedToken) this.setData({ error: message(error) });
    } finally {
      if (epoch === this._epoch) this.setData({ loading: false });
    }
  },
  handle() {
    if (!token() || this.data.loading || this.data.error || this.data.pending) return;
    if (!this.data.local) {
      this.setData({ composing: true, selected: null, subject: '', body: '' });
      return;
    }
    wx.navigateTo({ url: '/pages/operations/index?section=support' });
  },
  input(event: WechatMiniprogram.Input) {
    const field = String(event.currentTarget.dataset.field);
    if (['subject', 'body'].includes(field) && !this.data.busy && !this.data.pending) this.setData({ [field]: event.detail.value });
  },
  async more() {
    if (!this.data.next || this.data.loading) return;
    const epoch = this._epoch, started = token();
    this.setData({ loading: true });
    try {
      const result = await request<{ items: Ticket[]; next: string }>('/support?after=' + this.data.next);
      if (epoch === this._epoch && token() === started) this.setData({ rows: this.data.rows.concat(result.items.map(item => ({ id: item.id, title: item.subject, detail: '', status: labels[item.state] || item.state }))), next: result.next || '' });
    } catch (error) { if (epoch === this._epoch) this.setData({ error: message(error) }); }
    finally { if (epoch === this._epoch) this.setData({ loading: false }); }
  },
  async open(event: WechatMiniprogram.BaseEvent) {
    if (this.data.local || this.data.busy) return;
    const epoch = this._epoch, started = token();
    this.setData({ busy: true, error: '' });
    try {
      const selected = await request<Ticket>('/support/' + encodeURIComponent(String(event.currentTarget.dataset.id)));
      if (epoch === this._epoch && token() === started) this.setData({ selected, composing: false, body: '' });
    } catch (error) { if (epoch === this._epoch) this.setData({ error: message(error) }); }
    finally { if (epoch === this._epoch) this.setData({ busy: false }); }
  },
  async submit() {
    if (this.data.busy || this.data.pending || !this.data.body.trim()) return;
    const selected = this.data.selected;
    if (!selected && !this.data.subject.trim()) return;
    const pending: Pending = {
      path: selected ? '/support/' + selected.id + '/reply' : '/support',
      body: { body: this.data.body.trim(), requestKey: newRequestKey(), ...(selected ? { version: selected.version, close: false } : { subject: this.data.subject.trim() }) },
    };
    wx.setStorageSync(pendingKey(this.data.actorId), pending);
    this.setData({ pending });
    await this.sendPending();
  },
  async sendPending() {
    if (this.data.busy || !this.data.pending || !token()) return;
    const epoch = this._epoch, started = token(), key = pendingKey(this.data.actorId);
    const pending = this.data.pending;
    this.setData({ busy: true, error: '' });
    try {
      await request<Ticket>(pending.path, 'POST', pending.body);
      wx.removeStorageSync(key);
      if (epoch === this._epoch && token() === started) {
        this.setData({ pending: null, selected: null, composing: false, subject: '', body: '', busy: false });
        await this.load();
      }
    } catch (error) {
      if (epoch === this._epoch && token() === started) {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
          wx.removeStorageSync(key);
          this.setData({ pending: null });
        }
        this.setData({ error: message(error) });
      }
    } finally { if (epoch === this._epoch) this.setData({ busy: false }); }
  },
});
