import { localPreview, request, token, message, openLogin, ApiError, onSessionChange } from '../../utils/session';
import { chinaTime } from '../../utils/bus-orders';
import { customerServicePhone, dialCustomerService } from '../../utils/customer-service';
import { chooseSubscriptions, saveSubscriptions, type SubscriptionPlan, type ConsentReport } from '../../utils/subscriptions';
interface TripNotice {
  id: string;
  reason: string;
  status: string;
  stale: boolean;
  notice: string;
  changes: { label: string; before: string; after: string }[];
}
function decorateTripNotice(item: TripNotice) {
  const effective = item.status === 'EXECUTED' && !item.stale;
  const title = item.status === 'COLLECTING' ? '班次拟调整'
    : item.status === 'EXECUTED' ? '班次变更通知' : '班次调整';
  const states: Record<string, string> = {
    COLLECTING: '待确认', EXECUTED: '已生效', CANCELLED: '已撤回',
    PENDING_REVIEW: '待审核', REJECTED: '未通过',
  };
  return {
    ...item, title,
    stateLabel: item.stale ? '已过期' : states[item.status] || '待核对',
    detailLines: item.changes.map(change =>
      `${change.label}：原 ${change.before} / ${effective ? '现' : '拟'} ${change.after}`),
  };
}
interface Notice {
  id: string;
  title: string;
  body: string;
  state: string;
  createdAt: string;
}
Page({
  epoch: 0, subEpoch: 0, plan: null as SubscriptionPlan | null, pending: null as ConsentReport | null, pendingSession: '', savingReport: null as ConsentReport | null,
  _unsubscribe: null as (() => void) | null,
  data: {
    subAvailable: false, tripNotices: [] as ReturnType<typeof decorateTripNotice>[],
    expandedId: '',
    local: localPreview(),
    customerServicePhone,
    rows: [] as (Notice & {
      time: string;
      displayBody: string;
    })[], loading: false, busy: false, error: '', needsLogin: false, subReady: false, subBusy: false, subError: '', subRetry: false
  },
  onLoad() {
    this._unsubscribe = onSessionChange(() => this.clearSessionState());
  },
  clearSessionState() {
    this.onHide();
    this.pending = null;
    this.pendingSession = '';
    this.savingReport = null;
    this.setData({ subRetry: false, subError: '', error: '', loading: false, needsLogin: !token() });
  },
  onShow() {
    void this.load();
    void this.loadSubscriptions();
  }, onHide() {
    this.epoch++;
    this.subEpoch++;
    this.plan = null;
    this.setData({
      rows: [], tripNotices: [], subAvailable: false, busy: false, subReady: false, subBusy: false, expandedId: ''
    });
  }, onUnload() {
    this._unsubscribe?.();
    this._unsubscribe = null;
    this.clearSessionState();
  },
  async onPullDownRefresh() {
    try {
      await Promise.all([this.load(), this.loadSubscriptions()]);
    } finally {
      wx.stopPullDownRefresh();
    }
  },
  changes() {
    if (!token() || !this.data.tripNotices.length) return;
    wx.navigateTo({ url: '/pages/trip-changes/index' });
  },
  toggleMessage(event: WechatMiniprogram.BaseEvent) {
    const id = String(event.currentTarget.dataset.id || '');
    if (!this.data.rows.some(item => item.id === id))
      return;
    this.setData({
      expandedId: this.data.expandedId === id ? '' : id
    });
  },
  async loadSubscriptions() {
    if (this.data.subBusy)
      return;
    const epoch = ++this.subEpoch, t = token();
    this.plan = null;
    this.setData({
      subAvailable: false, subReady: false, subError: ''
    });
    if (!t || this.pendingSession !== t) {
      this.pending = null;
      this.pendingSession = '';
      this.setData({
        subRetry: false
      });
    }
    if (!t)
      return;
    try {
      const c = await request<{
        enabled: boolean;
        sendingEnabled: boolean;
      }>('/subscriptions/templates');
      if (epoch !== this.subEpoch || t !== token())
        return;
      if (!c.enabled) return;
      this.setData({ subAvailable: c.sendingEnabled });
      if (this.pending) {
        this.setData({
          subRetry: true
        });
      }
      else {
        const plan = await request<SubscriptionPlan>('/subscriptions/prepare', 'POST', {});
        if (epoch !== this.subEpoch || t !== token())
          return;
        this.plan = plan;
        this.setData({
          subReady: true, subRetry: false
        });
      }

    }
    catch (e) {
      if (epoch === this.subEpoch && t === token())
        this.setData({
          subError: message(e)
        });
    }
  },
  async subscribe() {
    if (this.data.subBusy || this.pending || !this.plan)
      return;
    const plan = this.plan, epoch = this.subEpoch, t = token();
    this.setData({
      subBusy: true, subError: ''
    });
    try {
      const result = await chooseSubscriptions(plan, t);
      if (epoch !== this.subEpoch || t !== token())
        return;
      this.pending = result;
      this.pendingSession = t;
      this.plan = null;
      this.setData({
        subReady: false, subRetry: true
      });
      await this.retrySubscription();
    }
    catch (e) {
      if (epoch === this.subEpoch && t === token())
        this.setData({
          subError: message(e)
        });
    }
    finally {
      if (epoch === this.subEpoch)
        this.setData({
          subBusy: false
        });
    }
  },
  async retrySubscription() {
    if (!this.pending || this.savingReport === this.pending)
      return;
    const report = this.pending, epoch = this.subEpoch, t = token();
    if (!t || t !== this.pendingSession)
      return;
    this.savingReport = report;
    this.setData({
      subBusy: true, subError: ''
    });
    try {
      await saveSubscriptions(report, t);
      if (epoch !== this.subEpoch || t !== token())
        return;
      this.pending = null;
      this.pendingSession = '';
      this.setData({
        subRetry: false
      });
    }
    catch (e) {
      if (epoch === this.subEpoch && t === token()) {
        // Only a definite request rejection can end replay. A timeout may have committed.
        if (e instanceof ApiError && (e.status === 400 || e.status === 409)) {
          this.pending = null;
          this.pendingSession = '';
          this.plan = null;
          this.setData({
            subRetry: false, subReady: false, subError: message(e)
          });
        }
        else
          this.setData({
            subError: message(e) + '；可重试保存，无需再次授权。'
          });
      }
    }
    finally {
      if (this.savingReport === report)
        this.savingReport = null;
      if (epoch === this.subEpoch)
        this.setData({
          subBusy: false
        });
    }
  },
  async load() {
    const epoch = ++this.epoch, t = token();
    this.setData({
      loading: true, error: '', needsLogin: !t, rows: [], tripNotices: []
    });
    if (!t) {
      this.setData({
        loading: false
      });
      return;
    }
    try {
      if (this.data.local) {
        const b = await request<{ messages: Notice[] }>('/operations');
        if (epoch !== this.epoch || t !== token()) return;
        this.setData({
          rows: b.messages.map(n => ({
            ...n, time: chinaTime(n.createdAt),
            displayBody: n.title === '订单进度更新' ? n.body.replace(/：CREATED$/, '：已提交') : n.body,
          })),
        });
      }
      const changes = await request<{ items: TripNotice[] }>('/trip-changes');
      if (epoch !== this.epoch || t !== token()) return;
      this.setData({ tripNotices: changes.items.map(decorateTripNotice) });
    }
    catch (e) {
      if (epoch === this.epoch && t === token())
        this.setData({
          error: message(e)
        });
    }
    finally {
      if (epoch === this.epoch)
        this.setData({
          loading: false, busy: false
        });
    }
  },
  async read(e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy)
      return;
    const n = this.data.rows.find(n => n.id === e.currentTarget.dataset.id);
    if (!n || n.state === 'READ')
      return;
    const epoch = this.epoch, t = token();
    this.setData({
      busy: true, error: ''
    });
    try {
      await request('/operations/messages/' + encodeURIComponent(n.id) + '/read', 'POST', {});
      if (epoch === this.epoch && t === token())
        await this.load();
    }
    catch (e) {
      if (epoch === this.epoch && t === token())
        this.setData({
          error: message(e)
        });
    }
    finally {
      if (epoch === this.epoch)
        this.setData({
          busy: false
        });
    }
  },
  callCustomerService() {
    dialCustomerService();
  },
  login() {
    openLogin();
  }, support() {
    wx.navigateTo({
      url: '/pages/operations/index?section=support'
    });
  }, home() {
    wx.switchTab({
      url: '/pages/home/index'
    });
  }
});
