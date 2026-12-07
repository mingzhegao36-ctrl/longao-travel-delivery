import { agreements } from '../../utils/agreements';
Page({
  data: { title: '', valid: false, sections: [] as { heading: string; text: string }[] },
  onLoad(options: Record<string, string | undefined>) {
    const agreement = agreements.find(item => item.key === options.key);
    if (!agreement) return;
    this.setData({ title: agreement.title, sections: agreement.sections, valid: true });
    wx.setNavigationBarTitle({ title: agreement.title });
  },
});
