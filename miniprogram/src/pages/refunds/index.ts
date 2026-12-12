import { scenarioSubscriptions } from '../../utils/subscriptions';
import { submitRefund } from '../../utils/refund-submit';
import { refundQuoteActions } from '../../utils/refund-auto-quote';
import { openRefundRules, closeRefundRules } from '../../utils/refund-rules';
import {ApiError,message,request,token,localPreview,onSessionChange} from '../../utils/session';
import {chinaTime,newRequestKey} from '../../utils/bus-orders';
import {
  refundBoardData, refundHistoryPage, resetRefundHistory, refundDetailData, refundReasonError, refundActionError, initialRefundData,
  refundStorageKeys, refundLoginUrl, type Refund, type Board, type Selection,
} from '../../utils/refunds';
const { storage, changeStorage } = refundStorageKeys(localPreview);
Page({
  showRefundRules() { openRefundRules(this); },
  closeRefundRules() { closeRefundRules(this); },
  orderId:'',epoch:0,quoteEpoch:0,quoteSession:'',
  unsubscribe: null as (() => void) | null,
  data: { ...initialRefundData },
  onLoad(q: Record<string, string | undefined>) {
    this.orderId = q.orderId || '';
    this.unsubscribe = onSessionChange(() => { this.onHide(); this.setData({ needsLogin: true }); });
  },
  onShow() { void this.load(); },
  async onPullDownRefresh() {
    try {
      if (!this.data.busy) await this.load();
    } finally {
      wx.stopPullDownRefresh?.();
    }
  },
  chooseOrder() {
    if (this.data.board?.user && !this.orderId) wx.switchTab({ url: '/pages/orders/index' });
  },
  onHide() {
    scenarioSubscriptions.clear(this);
    this.epoch++;
    this.quoteEpoch++;
    this.quoteSession = '';
    this.setData({
      ...resetRefundHistory(),
      reason: '', reasonError: '', reviewReason: '', reviewReasonError: '', busy: false, loading: false,
    });
  },
  onUnload() {
    this.unsubscribe?.();
    this.onHide();
  },
  login() {
    wx.navigateTo({ url: refundLoginUrl(this.orderId) });
  },
  endAction(epoch: number) {
    if (epoch !== this.epoch) return;
    if (!token()) {
      this.onHide();
      this.setData({ needsLogin: true });
    } else {
      this.setData({ busy: false });
    }
  },

  async load() {
    scenarioSubscriptions.clear(this);
    const epoch = ++this.epoch;
    const session = token();
    this.setData({
      loading: true, error: '', reasonError: '', reviewReason: '', reviewReasonError: '', needsLogin: !session,
      ...resetRefundHistory(),
    });
    if (!session) {
      this.setData({loading: false});
      return;
    }
    try {
      const board = await request<Board>('/refunds');
      if (epoch !== this.epoch || session !== token()) {
        return;
      }
      const boardData = refundBoardData(board, this.orderId, wx.getStorageSync(storage(board.actorId)),
        wx.getStorageSync(changeStorage(board.actorId)), chinaTime);
      this.setData(boardData);
      if (this.orderId && board.user) {
        const selection = await request<Selection>(`/refunds/orders/${encodeURIComponent(this.orderId)}`);
        if (epoch === this.epoch && session === token()) {
          this.setData({
            selection, origin: selection.departureAt ? chinaTime(selection.departureAt) : '以原票为准',
            ...refundHistoryPage(selection, boardData.rows, false, chinaTime),
          });
          if (!localPreview() && board.mode === 'WECHAT_PAY' && !this.data.pending && !this.data.pendingChange
            && !selection.tripSuspended) {
            void scenarioSubscriptions.prefetch(this, 'BUS_REFUND', () => epoch === this.epoch);
          }
          await this.choose({ detail: { value: selection.tickets?.filter(t => t.available).map(t => t.id) || [] } });
        }
      }
    } catch (e) {
      if (epoch === this.epoch && (session === token() || !token())) {
        this.setData({error: message(e), needsLogin: !token()});
      }
    } finally {
      if (epoch === this.epoch) {
        this.setData({loading: false});
      }
    }
  },
  toggleSection(e: WechatMiniprogram.BaseEvent) {
    const key = String(e.currentTarget.dataset.section);
    if (key === 'infoExpanded' || key === 'eventsExpanded' || key === 'rulesExpanded') {
      this.setData({ [key]: !this.data[key] });
    }
  },
  closeDetail() {
    if (this.data.busy) return;
    this.setData({ detail: null, infoExpanded: false, eventsExpanded: false, events: [] });
    void this.quote();
  },
  copyRefundId() {
    const id = this.data.detail?.id;
    if (!id) return;
    wx.setClipboardData({ data: id, fail: () => this.setData({ error: '复制失败，请重试' }) });
  },
  async moreRefunds() {
    const { nextCursor, busy, loading } = this.data;
    if (!this.orderId || !nextCursor || busy || loading) return;
    const epoch = this.epoch;
    const session = token();
    this.setData({ busy: true, error: '' });
    try {
      const path = '/refunds/orders/' + encodeURIComponent(this.orderId) + '?cursor=' + encodeURIComponent(nextCursor);
      const page = await request<Selection>(path);
      if (epoch !== this.epoch || session !== token()) return;
      this.setData(refundHistoryPage(page, this.data.rows, true, chinaTime));
    } catch (error) {
      if (epoch === this.epoch && session === token()) this.setData({ error: message(error) });
    } finally {
      this.endAction(epoch);
    }
  },
  choose(event: { detail: { value: string[] } }) {
    return refundQuoteActions.choose.call(this, event);
  },
  quote() { return refundQuoteActions.quote.call(this); },
  field(event: WechatMiniprogram.Input) { refundQuoteActions.field.call(this, event); },
  present(r: Refund, events: {actor_id: string; action: string; created_at: string}[] = []) {
    this.quoteEpoch++;
    this.setData({ quoteLoading: false, quote: null, quoteLines: [], quoteError: '' });
    this.setData(refundDetailData(r, this.data.rows, events, chinaTime));
    wx.pageScrollTo?.({ scrollTop: 0, duration: 0 });
  },
  async withdraw(){
    const r=this.data.detail;if(this.data.busy||this.data.pending||this.data.pendingChange||!this.data.board?.user||!r||!['PENDING','COORDINATION'].includes(r.state))return;
    const epoch=++this.epoch,session=token();this.setData({busy:true,error:''});
    try{
      const answer=await wx.showModal({title:'撤回退票申请',content:'撤回整笔申请后不再退款，座位保留。上车站发车后不能重新申请。确认撤回？',confirmText:'确认撤回'});
      if(epoch!==this.epoch||session!==token()||!answer.confirm)return;
      const result=await request<Refund>(`/refunds/${encodeURIComponent(r.id)}/withdraw`,'POST',{version:r.version});
      if(epoch!==this.epoch||session!==token())return;
      this.orderId=r.orderId;this.setData({selection:null,selected:[],quote:null,quoteLines:[]});this.present(result);
    }catch(e){if(epoch===this.epoch&&session===token())this.setData({error:message(e)+'；请查询原申请状态确认撤回结果。'});}
    finally{this.endAction(epoch);}
  },
  chooseWithdraw(e:WechatMiniprogram.CheckboxGroupChange){
    if(this.data.busy||this.data.pending||this.data.pendingChange)return;
    this.setData({withdrawTicketIds:e.detail.value,withdrawChoices:this.data.withdrawChoices.map(l=>({...l,checked:e.detail.value.includes(l.id)}))});
  },
  async withdrawSelected(){
    const r=this.data.detail,board=this.data.board,ticketIds=[...this.data.withdrawTicketIds];
    if(this.data.busy||this.data.pending||this.data.pendingChange||!board?.user||!r||!['PENDING','COORDINATION'].includes(r.state)||!ticketIds.length||ticketIds.length>=r.lines.length)return;
    const epoch=++this.epoch,session=token();this.setData({busy:true,error:''});
    try{
      const answer=await wx.showModal({title:'撤回所选乘客退票',content:`仅撤回选中的 ${ticketIds.length} 张票，其余票继续退票并保留原费率。撤回的票保留座位；上车站发车后不能重提。确认？`,confirmText:'确认撤回'});
      if(epoch!==this.epoch||session!==token()||!answer.confirm)return;
      const pendingChange={requestKey:newRequestKey(),refundId:r.id};wx.setStorageSync(changeStorage(board.actorId),pendingChange);this.setData({pendingChange});
      const result=await request<Refund>(`/refunds/${encodeURIComponent(r.id)}/withdraw-tickets`,'POST',{version:r.version,ticketIds,requestKey:pendingChange.requestKey});
      if(epoch!==this.epoch||session!==token())return;
      wx.removeStorageSync(changeStorage(board.actorId));this.orderId=r.orderId;this.setData({pendingChange:null,selection:null,selected:[],quote:null,quoteLines:[]});this.present(result);
    }catch(e){if(epoch===this.epoch&&session===token()){
      if(e instanceof ApiError&&e.status>=400&&e.status<500){wx.removeStorageSync(changeStorage(board.actorId));this.setData({pendingChange:null});}
      this.setData({error:message(e)+(this.data.pendingChange?'；部分撤回结果未知，请先查询本次操作。':'；请刷新申请后核对。')});
    }}finally{this.endAction(epoch);}
  },
  async recoverWithdrawal(){
    const {pendingChange,board}=this.data;if(!pendingChange||!board||this.data.busy)return;
    const epoch=++this.epoch,session=token();this.setData({busy:true,error:''});
    try{
      const result=await request<{refund:Refund|null;withdrawal:unknown}>('/refunds/withdrawals/' + encodeURIComponent(pendingChange.requestKey)
        + '?refundId=' + encodeURIComponent(pendingChange.refundId));
      if(epoch!==this.epoch||session!==token())return;
      wx.removeStorageSync(changeStorage(board.actorId));this.setData({pendingChange:null,quote:null,quoteLines:[],selection:null,selected:[],error:result.withdrawal?'':'未查到本次部分撤回，请刷新申请后核对再操作。'});
      if(result.refund){this.orderId=result.refund.orderId;this.present(result.refund);}
    }catch(e){if(epoch===this.epoch&&session===token())this.setData({error:message(e)});}
    finally{this.endAction(epoch);}
  },
  submit() { return submitRefund.call(this); },
  async recoverApplication() {
    const { pending, board, busy } = this.data;
    if (!pending || !board || busy) return;
    const epoch = ++this.epoch;
    const session = token();
    this.setData({ busy: true, error: '' });
    try {
      const path = '/refunds/requests/' + encodeURIComponent(pending.requestKey);
      const result = await request<{ refund: Refund | null }>(path);
      if (epoch !== this.epoch || session !== token()) return;
      wx.removeStorageSync(storage(board.actorId));
      this.setData({
        pending: null, quote: null, quoteLines: [],
        error: result.refund ? '' : '未查到原申请，请刷新后重新选择，系统会校验重复票券。',
      });
      if (result.refund) this.present(result.refund);
    } catch (error) {
      if (epoch === this.epoch && session === token()) this.setData({ error: message(error) });
    } finally {
      this.endAction(epoch);
    }
  },
  async open(e: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    const epoch = ++this.epoch;
    const session = token();
    this.setData({quoteLoading: false, quote: null, quoteLines: [], quoteError: '', busy: true, error: '', detail: null, events: [], reviewReason: '', reviewReasonError: ''});
    try {
      const r = await request<{refund: Refund; events: {actor_id: string; action: string; created_at: string}[]}>(
        '/refunds/' + encodeURIComponent(String(e.currentTarget.dataset.id)),
      );
      if (epoch === this.epoch && session === token()) this.present(r.refund, r.events);
    } catch (e) {
      if (epoch === this.epoch && session === token()) this.setData({error: message(e)});
    } finally {
      if (epoch === this.epoch) this.setData({busy: false});
    }
  },
  async action(e: WechatMiniprogram.BaseEvent) {
    const refund = this.data.detail;
    const board = this.data.board;
    const action = String(e.currentTarget.dataset.action);
    const allowed = ['approve', 'reject', 'execute', 'recover', 'simulate-success'];
    if (this.data.busy || !refund || !board || !allowed.includes(action)) {
      return;
    }
    const review = ['approve', 'reject'].includes(action);
    if (review && !board.canReview) {
      return;
    }
    if (['execute', 'simulate-success'].includes(action) && !board.canExecute) {
      return;
    }
    if (action === 'simulate-success' && board.mode !== 'LOCAL_SIMULATION') {
      return;
    }
    if (action === 'execute' && board.mode !== 'WECHAT_PAY' && board.mode !== 'LOCAL_SIMULATION') {
      this.setData({error: '退款模式尚未确认，请刷新后重试'});
      return;
    }
    if (review) {
      const reviewReasonError = refundReasonError(this.data.reviewReason, '审核原因');
      this.setData({reviewReasonError, error: ''});
      if (reviewReasonError) {
        return;
      }
    }
    const epoch = ++this.epoch;
    const session = token();
    this.setData({busy: true, error: ''});
    try {
      const path = `/refunds/${encodeURIComponent(refund.id)}/${review ? 'review' : action}`;
      const body = review
        ? {version: refund.version, action: action === 'approve' ? 'APPROVE' : 'REJECT', reason: this.data.reviewReason}
        : {version: refund.version};
      const result = await request<Refund | {
        refund: Refund;
        events: {actor_id: string; action: string; created_at: string}[];
      }>(path, 'POST', body);
      if (epoch === this.epoch && session === token()) {
        if ('refund' in result) {
          this.present(result.refund, result.events);
        } else {
          this.present(result);
        }
      }
    } catch (e) {
      if (epoch === this.epoch && session === token()) {
        this.setData({error: refundActionError(message(e), action, e instanceof ApiError ? e.status : undefined)});
      }
    } finally {
      this.endAction(epoch);
    }
  },
});
