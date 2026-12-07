import { ApiError, type ModuleItem, type RecordItem, message, openLogin, request, token } from '../../utils/session';

Page({
  epoch: 0,
  data: {
    loading: true,
    error: '',
    needsLogin: false,
    missingModule: false,
    key: '',
    id: '',
    demo: false,
    title: '',
    note: '',
    records: [] as RecordItem[],
    record: null as RecordItem | null,
  },
  onLoad(query: Record<string, string | undefined>) {
    this.setData({ key: query.key ?? '', id: query.id ?? '' });
  },
  onShow() {
    void this.load();
  },
  onHide() {
    this.epoch++;
    this.setData({ records: [], record: null, loading: false, error: '', title: '', note: '' });
  },
  onUnload() {
    this.onHide();
  },
  async load() {
    const epoch = ++this.epoch;
    const key = this.data.key;
    let destination = '';
    if (key.startsWith('checkin-')) destination = 'checkin';
    if (key.startsWith('refunds-')) destination = 'refunds';
    if (key.startsWith('corrections-')) destination = 'corrections';
    if (['dispatch', 'tasks', 'exceptions', 'merchant-dispatch'].includes(key)) destination = 'dispatch';
    if (destination) {
      wx.redirectTo({ url: `/pages/${destination}/index` });
      return;
    }
    const startedToken = token();
    this.setData({
      loading: true,
      error: '',
      needsLogin: !startedToken,
      missingModule: !key.trim(),
      records: [],
      record: null,
      title: '',
      note: '',
    });
    if (!startedToken) {
      this.setData({ loading: false });
      return;
    }
    if (!key.trim()) {
      this.setData({ loading: false, error: '请从办公入口选择功能' });
      return;
    }
    const path = `/workbench/modules/${encodeURIComponent(key)}`;
    try {
      if (this.data.id) {
        const res = await request<{ record: RecordItem; demo: boolean }>(
          `${path}/records/${encodeURIComponent(this.data.id)}`,
        );
        if (epoch !== this.epoch || token() !== startedToken) return;
        this.setData({ ...res, title: '记录详情', note: '' });
      } else {
        const res = await request<{ module: ModuleItem; demo: boolean; records: RecordItem[]; note: string }>(path);
        if (epoch !== this.epoch || token() !== startedToken) return;
        this.setData({ title: res.module.title, demo: res.demo, records: res.records, note: res.note });
      }
      wx.setNavigationBarTitle({ title: this.data.title });
    } catch (error) {
      if (epoch === this.epoch && (token() === startedToken || !token())) {
        this.setData({ error: message(error), needsLogin: error instanceof ApiError && error.status === 401 });
      }
    } finally {
      if (epoch === this.epoch) this.setData({ loading: false });
    }
  },
  login() {
    openLogin();
  },
  open(event: WechatMiniprogram.BaseEvent) {
    const key = encodeURIComponent(this.data.key);
    const id = encodeURIComponent(String(event.currentTarget.dataset.id));
    wx.navigateTo({ url: `/pages/module/index?key=${key}&id=${id}` });
  },
  back() {
    wx.redirectTo({ url: '/pages/workbench/index' });
  },
});
