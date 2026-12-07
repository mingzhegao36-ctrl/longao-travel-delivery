import { localPreview, token, request, message, openLogin } from '../../utils/session';
interface RecordItem {
  id: string;
  name?: string;
  subject?: string;
  state: string;
  discountFen?: number;
  expiresAt?: string;
}
interface Board { role: string; claims: RecordItem[] }
const labels: Record<string, string> = {
  PENDING: '待审核', APPROVED: '已通过', REJECTED: '未通过', SUSPENDED: '已停用',
  OPEN: '待回复', ANSWERED: '已回复', CLOSED: '已结束', USED: '已使用',
};
Page({
  _epoch: 0,
  data: {
    local: localPreview(), loading: false, needsLogin: false, error: '',
    rows: [] as { id: string; title: string; detail: string; status: string }[],
  },
  onShow() { void this.load(); },
  onHide() { this._epoch++; this.setData({ rows: [], loading: false, error: '', needsLogin: false }); },
  onUnload() { this.onHide(); },
  login() { openLogin(); },
  async load() {
    const epoch = ++this._epoch;
    const startedToken = token();
    this.setData({ rows: [], error: '', needsLogin: !startedToken, loading: false });
    if (!this.data.local || !startedToken) return;
    this.setData({ loading: true });
    try {
      const board = await request<Board>('/operations');
      if (epoch !== this._epoch || token() !== startedToken) return;
      if (board.role !== 'USER') throw new Error('请使用用户身份查看');
      this.setData({ rows: board.claims.map(item => ({
        id: item.id,
        title: item.name || item.subject || '优惠中心',
        detail: item.discountFen === undefined ? '' : '¥' + (item.discountFen / 100).toFixed(2),
        status: labels[item.state] || (item.expiresAt && Date.parse(item.expiresAt) <= Date.now() ? '已失效' : '未使用'),
      })) });
    } catch (error) {
      if (epoch === this._epoch && token() === startedToken) this.setData({ error: message(error) });
    } finally {
      if (epoch === this._epoch) this.setData({ loading: false });
    }
  },
  handle() {
    if (!this.data.local || !token() || this.data.loading || this.data.error) return;
    wx.navigateTo({ url: '/pages/operations/index?section=content' });
  },
});
