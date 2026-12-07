import FeeReturnPanel from './FeeReturnPanel';
import { customRefundFen, adminRefundLabel, executionAction, reasonError } from '@/lib/longao/refund-form';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ApiError } from '@/lib/longao/staff-api';
import type { Refund, RefundDetail, Page } from '@/lib/longao/types';
import { money, status, chinaTime, refundKindLabel } from '@/lib/longao/types';
import { StatusBadge, StatusBanner, actionLinkButton, BusinessHeading, BusinessModal, BusinessTable, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';

export default function LongaoRefunds() {
  const { api } = useLongaoAuth();
  const [params] = useSearchParams();
  const orderId = params.get('order') || '';
  const [rows, setRows] = useState<Refund[]>([]);
  const [next, setNext] = useState('');
  const [filter, setFilter] = useState('');
  const [detail, setDetail] = useState<RefundDetail>();
  const [confirmation, setConfirmation] = useState<RefundDetail>();
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [message, setMessage] = useState('');
  const paid = detail?.refund.lines.reduce((sum, line) => sum + line.paidFen, 0) ?? 0;
  const customAmountFen = customRefundFen(amount, paid);
  const invalidReason = reasonError(reason);
  const epoch = useRef(0);
  const listEpoch = useRef(0);
  const pendingAction = useRef(false);
  useEffect(() => {
    epoch.current++;
    listEpoch.current++;
    pendingAction.current = false;
    setRows([]);
    setNext('');
    setDetail(undefined);
    setConfirmation(undefined);
    setReason('');
    setMessage('');
    setUncertain(false);
    setRefreshRequired(false);
    const epochRef = epoch;
    const listEpochRef = listEpoch;
    return () => {
      epochRef.current++;
      listEpochRef.current++;
    };
  }, [api, filter, orderId]);
  async function currentRequest<T>(path: string, method = 'GET', body?: object) {
    const generation = epoch.current;
    const result = await api.request<T>(path, method, body);
    if (generation !== epoch.current) throw new Error('STALE_VIEW');
    return result;
  }

  const load = useCallback(async (cursor = '') => {
    if (pendingAction.current) return;
    const generation = epoch.current;
    const request = ++listEpoch.current;
    setBusy(true);
    setMessage('');
    try {
      const query = new URLSearchParams({ ...(filter ? { state: filter } : {}), ...(orderId ? { orderId } : {}), ...(cursor ? { cursor } : {}) });
      const result = await api.request<Page<Refund>>('/admin/refunds?' + query);
      if (generation !== epoch.current || request !== listEpoch.current) return;
      setRows(old => cursor ? [...old, ...result.items] : result.items);
      setNext(result.nextCursor || '');
    } catch (err) {
      if (generation === epoch.current && request === listEpoch.current) {
        setMessage(err instanceof Error ? err.message : '退款列表读取失败');
      }
    } finally {
      if (generation === epoch.current && request === listEpoch.current) setBusy(false);
    }
  }, [api, filter, orderId]);
  useEffect(() => { void load(); }, [load]);
  async function run(work: () => Promise<void>) {
    if (busy || pendingAction.current) return;
    const generation = epoch.current;
    pendingAction.current = true;
    setBusy(true);
    setMessage('');
    try { await work(); }
    catch (err) {
      if (generation === epoch.current) setMessage(err instanceof Error ? err.message : '操作未完成');
    } finally {
      if (generation === epoch.current) {
        pendingAction.current = false;
        setBusy(false);
      }
    }
  }
  function update(value: RefundDetail) {
    setDetail(value);
    setRows(old => old.map(row => row.id === value.refund.id ? value.refund : row));
  }
  async function open(id: string) {
    setConfirmation(undefined);
    const value = await currentRequest<RefundDetail>('/admin/refunds/' + encodeURIComponent(id));
    update(value);
    setUncertain(false);
    setRefreshRequired(false);
    setReason('');
    setAmount('');
  }
  async function submit(action: string, body: object) {
    const generation = epoch.current;
    if (action === 'review' || action === 'replace-closed') {
      const error = reasonError(reason);
      if (error) throw new Error(error);
    }
    setUncertain(true);
    try {
      update(await currentRequest<RefundDetail>('/admin/refunds/' + detail.refund.id + '/' + action, 'POST', body));
      setUncertain(false);
    } catch (err) {
      if (generation !== epoch.current) throw err;
      if (err instanceof ApiError && err.status >= 400 && err.status < 500
        && err.status !== 408 && err.code !== 'DEPENDENCY_UNAVAILABLE') {
        setUncertain(false);
        setConfirmation(undefined);
        if (err.status === 409) setRefreshRequired(true);
      }
      throw err;
    }
  }
  async function prepare() {
    if (executionAction(detail) === 'replace-closed' && invalidReason) throw new Error(invalidReason);
    const current = await currentRequest<RefundDetail>('/admin/refunds/' + detail.refund.id);
    const previous = detail;
    update(current);
    if (executionAction(current) !== executionAction(previous) || !executionAction(current)
      || current.executionMode !== previous.executionMode || current.refund.version !== previous.refund.version
      || current.refund.amountFen !== previous.refund.amountFen || current.refund.lines.length !== previous.refund.lines.length
      || previous.refund.lines.some(line => !current.refund.lines.some(other => other.ticketId === line.ticketId && other.refundFen === line.refundFen))) {
      throw new Error('退款状态、权限或金额已变化，请核对最新详情。');
    }
    setConfirmation(current);
  }
  return <>
    <BusinessHeading title="退款管理" description="核对小程序退款申请、审核意见与原路退款状态。"><button className={secondaryButton} disabled={busy || uncertain} onClick={() => void load()}>刷新列表</button></BusinessHeading>
    <div className={`${panel} mb-6 flex flex-wrap items-center gap-4`}><label className="flex items-center gap-3 text-sm">退款状态<select className={field} disabled={busy || uncertain} value={filter} onChange={event => setFilter(event.target.value)}><option value="">全部状态</option>{['PENDING', 'COORDINATION', 'APPROVED', 'PROCESSING', 'SUCCEEDED', 'REJECTED', 'WITHDRAWN', 'REVIEW'].map(state => <option key={state} value={state}>{status(state)}</option>)}</select></label>{orderId && <div className="flex flex-wrap items-center gap-2 text-sm text-on-surface-variant">
      <span>当前仅看单笔订单退款</span>
      {busy || uncertain ? <span aria-disabled="true" className="px-3 opacity-60">查看全部退款</span>
        : <Link to="/admin/refunds" className={actionLinkButton}>查看全部退款</Link>}
    </div>}</div>
    {message && !detail && <StatusBanner tone="error" className="mb-4">{message}</StatusBanner>}
    <BusinessTable headings={['订单号', '退款类型', '申请金额', '手续费', '状态', '操作']} empty={!rows.length ? busy ? '正在读取…' : '暂无退款申请' : undefined}>
      {rows.map(row => <tr key={row.id} className="whitespace-nowrap">
        <td className="font-mono font-semibold">{row.orderNo || row.orderId}</td>
        <td><StatusBadge tone={row.feePolicy === 'ADMIN_FULL' ? 'ok' : row.feePolicy === 'ADMIN_CUSTOM' ? 'info' : 'neutral'}>
          {adminRefundLabel(row.feePolicy) || refundKindLabel(row.kind)}
        </StatusBadge></td>
        <td className="font-semibold tabular-nums">{money(row.amountFen)}</td>
        <td className="tabular-nums">{money(row.feeFen)}</td>
        <td><StatusBadge state={row.state} dot>{status(row.state)}</StatusBadge></td>
        <td><button className={actionLinkButton} disabled={busy || uncertain} onClick={() => void run(() => open(row.id))}>查看申请</button></td>
      </tr>)}
    </BusinessTable>
    {next && <button className={secondaryButton + ' mt-5'} disabled={busy || uncertain} onClick={() => void load(next)}>加载更多</button>}
    {detail && <BusinessModal title={detail.refund.kind === 'ADMIN_FEE_RETURN' ? '手续费补退单' : '退款申请'} close={() => { if (!busy && !pendingAction.current && !uncertain) { setDetail(undefined); setConfirmation(undefined); } }}>
      <p>{detail.refund.orderNo || detail.refund.orderId} · {status(detail.refund.state)}</p>
      <div className="grid gap-4 sm:grid-cols-3">{[['原付款', detail.originalPaidFen], ['本次退款', detail.refund.amountFen], ['已退金额', detail.succeededFen]].map(([label, amount]) => <div key={label} className={panel}><p className="text-sm text-on-surface-variant">{label}</p><p className="mt-3 text-2xl font-semibold tabular-nums">{money(Number(amount))}</p></div>)}</div>
      {adminRefundLabel(detail.refund.feePolicy) && <p className="rounded-xl bg-primary/10 p-4 font-semibold text-primary">{adminRefundLabel(detail.refund.feePolicy)} · {detail.refund.lines.length} 张 · 手续费 {money(detail.refund.feeFen)}</p>}
      <p>申请原因：{detail.refund.reason}</p><p className="text-sm text-on-surface-variant">{chinaTime(detail.refund.createdAt)} · 版本 {detail.refund.version}</p>
      <BusinessTable headings={['票券', '实付', '手续费', '本次退回']}>{detail.refund.lines.map(line => <tr key={line.ticketId} className="whitespace-nowrap tabular-nums"><td>{line.nameMasked}</td><td>{money(line.paidFen)}</td><td>{money(line.feeFen)}</td><td>{money(line.refundFen)}</td></tr>)}</BusinessTable>
      {message && <StatusBanner tone="error">{message}</StatusBanner>}
      {uncertain ? <div className={panel}><StatusBanner>上次提交结果尚未确认，请先查询原退款结果。</StatusBanner><button className={secondaryButton + ' mt-3'} disabled={busy} onClick={() => void run(async () => { update(await currentRequest<RefundDetail>('/admin/refunds/' + detail.refund.id + '/recover', 'POST', {})); setUncertain(false); setConfirmation(undefined); })}>查询原结果</button></div> : <>
        {detail.feeReturn && !confirmation && <FeeReturnPanel key={detail.refund.id} detail={detail} disabled={busy || refreshRequired}
          open={id => void run(() => open(id))} submit={(action, body) => void run(() => submit(action, body))} />}
        {refreshRequired && <div className={panel}>
          <StatusBanner>退款记录可能已变化，请刷新申请后重新核对。</StatusBanner>
          <button className={secondaryButton + ' mt-3'} disabled={busy}
            onClick={() => void run(() => open(detail.refund.id))}>刷新申请</button>
        </div>}
        {((detail.canReview && ['PENDING', 'COORDINATION'].includes(detail.refund.state)) || executionAction(detail) === 'replace-closed') && <label className="block space-y-2 text-sm">
          处理原因
          <input className={field} type="text" maxLength={200} value={reason} disabled={busy || refreshRequired}
            aria-invalid={!!reason && !!invalidReason}
            onChange={event => { setReason(event.target.value); setConfirmation(undefined); }} />
          {!!reason && invalidReason && <span role="alert" className="block text-error">{invalidReason}</span>}
        </label>}
        {detail.canReview && ['PENDING', 'COORDINATION'].includes(detail.refund.state) && <div className="flex flex-wrap gap-3">
          {[['APPROVE', '批准申请'], ['REJECT', '驳回申请']].map(([action, label]) => <button key={action}
            className={secondaryButton} disabled={busy || refreshRequired || !!invalidReason}
            onClick={() => void run(async () => {
              await submit('review', { version: detail.refund.version, action, reason: reason.trim() });
              setReason('');
            })}>{label}</button>)}
          {detail.canWaiveRefundFee && !detail.refund.kind && <section className={panel + ' w-full space-y-2'}>
            <h3 className="font-semibold">自定义金额批准</h3>
            <p>所选票实付 {money(paid)}，可填范围 ¥0.01 ～ {money(paid)}</p>
            <label className="block space-y-2 text-sm">核准退款金额（元）
              <input className={field} inputMode="decimal" value={amount} disabled={busy || refreshRequired}
                onChange={event => setAmount(event.target.value)} />
            </label>
            {customAmountFen === undefined ? <p>请输入范围内的金额，最多两位小数。</p>
              : <p>手续费差额 {money(paid - customAmountFen)}</p>}
            <button className={primaryButton} disabled={busy || refreshRequired || !!invalidReason || customAmountFen === undefined}
              onClick={() => void run(async () => {
                if (customAmountFen === undefined) throw new Error('请填写有效的核准退款金额');
                await submit('review', { version: detail.refund.version, action: 'APPROVE', customAmountFen, reason: reason.trim() });
                setAmount('');
                setReason('');
              })}>按自定义金额批准</button>
          </section>}
          {detail.canWaiveRefundFee && detail.refund.feeFen > 0 && <div
            className="w-full space-y-3 rounded-xl border border-amber-500/50 bg-amber-500/10 p-4">
            <p>免除手续费 {money(detail.refund.feeFen)}，按所选票券 100% 实付金额原路退回
              {' '}{money(detail.refund.lines.reduce((sum, line) => sum + line.paidFen, 0))}。批准后需核对并执行退款。</p>
            <button className={primaryButton} disabled={busy || refreshRequired || !!invalidReason}
              onClick={() => void run(async () => {
                await submit('review', {
                  version: detail.refund.version, action: 'APPROVE', waiveFee: true, reason: reason.trim(),
                });
                setReason('');
              })}>免手续费全款批准</button>
          </div>}
        </div>}
        {executionAction(detail) && !confirmation && <button className={primaryButton}
          disabled={busy || refreshRequired || (executionAction(detail) === 'replace-closed' && !!invalidReason)}
          onClick={() => void run(prepare)}>核对执行退款</button>}
        {confirmation && <div className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-5">
          <p>确认按上述 {confirmation.refund.lines.length} 张票券原路退回 {money(confirmation.refund.amountFen)}？</p>
          <p className="mt-2">{adminRefundLabel(confirmation.refund.feePolicy) || refundKindLabel(confirmation.refund.kind)} · 手续费 {money(confirmation.refund.feeFen)}</p>
          <p className="mt-2 break-words">退款原因：{confirmation.refund.reason}</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <button className={primaryButton} disabled={busy} onClick={() => void run(async () => {
              const action = executionAction(confirmation);
              const { version, amountFen, feePolicy } = confirmation.refund;
              const needsAmount = confirmation.executionMode === 'OWNER_CONFIRMED' || feePolicy === 'ADMIN_CUSTOM' || action === 'resume';
              const body = action === 'replace-closed' ? { version, amountFen, reason: reason.trim() }
                : needsAmount ? { version, amountFen } : { version };
              setConfirmation(undefined);
              await submit(action, body);
            })}>确认原路退款</button>
            <button className={secondaryButton} disabled={busy} onClick={() => setConfirmation(undefined)}>返回核对</button>
          </div>
        </div>}
      </>}
    </BusinessModal>}
  </>;
}
