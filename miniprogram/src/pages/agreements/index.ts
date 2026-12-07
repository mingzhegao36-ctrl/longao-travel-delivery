import { agreements } from '../../utils/agreements';
Page({
  data: { agreements },
  open(event: WechatMiniprogram.BaseEvent) {
    const key = String(event.currentTarget.dataset.key || '');
    if (!agreements.some(item => item.key === key)) return;
    wx.navigateTo({ url: '/pages/agreement-detail/index?key=' + encodeURIComponent(key) });
  },
});
