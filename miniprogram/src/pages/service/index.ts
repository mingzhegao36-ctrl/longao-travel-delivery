const names: Record<string, string> = { bus: '直通车' };
Page({
  data: { title: '出行服务' },
  onLoad(query: Record<string, string | undefined>) {
    const title = names[query.type ?? ''] ?? '出行服务';
    this.setData({ title });
    wx.setNavigationBarTitle({ title });
  },
  goHome() { wx.switchTab({ url: '/pages/home/index' }); },
});
