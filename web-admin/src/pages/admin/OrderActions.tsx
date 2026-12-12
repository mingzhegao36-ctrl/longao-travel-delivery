import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ApiError } from '@/lib/longao/staff-api';
import { customRefundFen, adminRefundLabel } from '@/lib/longao/refund-form';
import { money, type OrderDetail, type RefundQuote } from '@/lib/longao/types';
import { BusinessTable, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';

export default function OrderActions({ detail, refresh }: { detail: OrderDetail; refresh: () => Promise<void> }) {
  const { api, me } = useLongaoAuth();
  const available = detail.tickets.filter(ticket => ticket.state === 'ISSUED' && (ticket.refundableFen ?? ticket.unitFareFen) > 0);
  const [selection, setTickets] = useState<string[]>(() => detail.canWaiveRefundFee
    ? available.map(ticket => ticket.id) : []);
  const [priced, setQuote] = useState<{ key: string; value: RefundQuote }>();
  const [quoteError, setQuoteError] = useState('');
  const [retry, setRetry] = useState(0);
  const [mode, setMode] = useState<'ADMIN_FULL' | 'ADMIN_CUSTOM'>('ADMIN_FULL');
  const [amount, setAmount] = useState('');
  const feePolicy = detail.canWaiveRefundFee ? mode : 'STANDARD';
  const [confirming, setConfirming] = useState(false);
  const selected = available.filter(ticket => selection.includes(ticket.id));
  const tickets = selected.map(ticket => ticket.id);
  const paid = selected.reduce((sum, ticket) => sum + (ticket.refundableFen ?? ticket.unitFareFen), 0);
  const custom = feePolicy === 'ADMIN_CUSTOM';
  const customAmountFen = customRefundFen(amount, paid);
  const policyInput: { feePolicy: RefundQuote['feePolicy']; customAmountFen?: number } = { feePolicy, ...(custom ? { customAmountFen } : {}) };
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [action, setAction] = useState('');
  const [busy, setBusy] = useState(false);
  const pendingAction = useRef(false);
  const epoch = useRef(0);
  useEffect(() => {
    pendingAction.current = false;
    const epochRef = epoch;
    return () => {
      epochRef.current++;
    };
  }, [api, detail.id]);
  async function currentRequest<T>(path: string, method = 'GET', body?: object) {
    const generation = epoch.current;
    const result = await api.request<T>(path, method, body);
    if (generation !== epoch.current) throw new Error('STALE_VIEW');
    return result;
  }
  async function currentRefresh() {
    const generation = epoch.current;
    await refresh();
    if (generation !== epoch.current) throw new Error('STALE_VIEW');
  }
  const [message, setMessage] = useState('');
  const storage = `longao.web.refund.apply.${me.principal.staffId}.${detail.id}`;
  type Application = {
    requestKey: string; priceToken: string; ticketIds: string[]; reason: string;
    feePolicy?: RefundQuote['feePolicy']; customAmountFen?: number;
  };
  const [pending, setPending] = useState<Application>(() => {
    try { return JSON.parse(sessionStorage.getItem(storage) || 'null'); } catch { return null; }
  });
  const quoteKey = detail.canApply && detail.status === 'PAID' && !pending && tickets.length
    && (!custom || customAmountFen !== undefined)
    ? JSON.stringify({ id: detail.id, paid, ticketIds: tickets, ...policyInput }) : '';
  const quote = priced?.key === quoteKey ? priced.value : undefined;
  useEffect(() => {
    setQuoteError('');
    setConfirming(false);
    setQuote(undefined);
    if (!quoteKey) return;
    let current = true;
    const timer = window.setTimeout(() => {
      const { id, ticketIds, feePolicy, customAmountFen } = JSON.parse(quoteKey);
      const input = { ticketIds, feePolicy, ...(customAmountFen !== undefined ? { customAmountFen } : {}) };
      void api.request<RefundQuote>('/admin/refunds/orders/' + id + '/quote', 'POST', input)
        .then(value => { if (current) setQuote({ key: quoteKey, value }); })
        .catch(error => { if (current) setQuoteError(error instanceof Error ? error.message : '暂时无法计算退款金额'); });
    }, 240);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [api, quoteKey, retry]);

  async function run(work: () => Promise<void>) {
    if (pendingAction.current) return;
    const generation = epoch.current;
    pendingAction.current = true;
    setBusy(true);
    setMessage('');
    try { await work(); } catch (err) {
      if (generation === epoch.current) setMessage(err instanceof Error ? err.message : '操作未完成');
    }
    finally {
      if (generation === epoch.current) {
        pendingAction.current = false;
        setBusy(false);
      }
    }
  }
  function clear() {
    setPending(null);
    sessionStorage.removeItem(storage);
  }
  async function apply(body: NonNullable<typeof pending>) {
    const generation = epoch.current;
    try {
      await currentRequest('/admin/refunds/orders/' + detail.id + '/apply', 'POST', body);
      clear();
      setQuote(undefined);
      setConfirming(false);
      setTickets([]);
      await currentRefresh();
      setMessage('退票申请已登记，请到退款管理查看审核状态。');
    } catch (err) {
      if (generation !== epoch.current) throw err;
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408) {
        clear();
        setQuote(undefined);
        setConfirming(false);
      }
      throw err;
    }
  }
  return <div className="space-y-5">
    {message && <p role="alert" className="text-error">
      {message}
      {(message === '退票申请已登记，请到退款管理查看审核状态。'
        || message === '已查到原退票申请，请到退款管理查看。') && <>
        {' '}
        <Link to={'/admin/refunds?order=' + encodeURIComponent(detail.id)}>查看本单退款</Link>
      </>}
    </p>}
    {detail.canResolvePayment && <section className={panel + ' space-y-4'}>
      <h3 className="text-lg font-semibold">收款异常核对</h3>
      <p className="text-sm">{detail.paymentReview === 'ORDER_NOT_EXIST' ? '渠道暂未查到原支付单，请核对原交易。' : '订单存在已收款但未正常出票的情况，请核对退回记录。'}</p>
      {detail.unticketedRefundId && <p>已登记退款编号：{detail.unticketedRefundId}</p>}
      <div className="flex flex-wrap gap-3">
        {detail.paymentReview === 'ORDER_NOT_EXIST' && <button className={secondaryButton} disabled={busy} onClick={() => setAction('RECHECK')}>重新查询原支付单</button>}
        {detail.paymentReview === 'ORDER_NOT_EXIST' && <button className={secondaryButton} disabled={busy || !detail.missingReviewAt} onClick={() => setAction('CONFIRM_MISSING')}>登记未收款核对</button>}
        {['LATE_PAYMENT', 'PAID_AFTER_CLOSE'].includes(detail.paymentReview) && <button className={secondaryButton} disabled={busy || !!detail.unticketedRefundId} onClick={() => setAction('REGISTER_REFUND')}>登记已收未出票退款</button>}
      </div>
      {action && <div className="space-y-4 rounded-xl border border-outline-variant p-4">
        <p>确认核对当前订单的原支付流水？状态变化后会重新读取订单。</p>
        {action === 'CONFIRM_MISSING' && <label className="block space-y-2 text-sm">核对凭证编号<input className={field} maxLength={64} value={evidence} onChange={event => setEvidence(event.target.value)} placeholder="4至64位字母、数字、短横线或下划线" /></label>}
        <button className={primaryButton} disabled={busy || (action === 'CONFIRM_MISSING' && !/^[A-Za-z0-9_-]{4,64}$/.test(evidence))} onClick={() => void run(async () => {
          const chosen = action;
          setAction('');
          try {
            await currentRequest('/admin/orders/' + detail.id + '/payment-exception', 'POST', {
              action: chosen, ...(chosen === 'CONFIRM_MISSING' ? { evidenceRef: evidence } : {}),
            });
            setMessage('原交易核对完成。');
          } finally { await currentRefresh(); }
        })}>确认核对</button>
      </div>}
    </section>}
    {pending ? <section className={panel + ' space-y-4'}>
      <p>原退票申请结果待核对，已暂停新申请。</p>
      <button className={secondaryButton} disabled={busy} onClick={() => void run(async () => {
        const result = await currentRequest<{ refund: unknown }>('/admin/refunds/orders/' + detail.id + '/requests/' + pending.requestKey);
        if (result.refund) {
          clear();
          setQuote(undefined);
          setConfirming(false);
          await currentRefresh();
          setMessage('已查到原退票申请，请到退款管理查看。');
        } else await apply(pending);
      })}>核对原退票申请</button>
    </section> : detail.canApply && detail.status === 'PAID' && available.length > 0 && <section className={panel + ' space-y-4'}>
      <h3 className="text-lg font-semibold">{detail.canWaiveRefundFee && !custom ? '全款退款（免手续费）' : '代客申请退票'}</h3>
      {detail.canWaiveRefundFee && <label className="block space-y-2 text-sm">
        退款方式
        <select className={field} value={mode} disabled={busy} onChange={event => {
          setMode(event.target.value === 'ADMIN_CUSTOM' ? 'ADMIN_CUSTOM' : 'ADMIN_FULL');
          setQuote(undefined);
          setConfirming(false);
          setMessage('');
        }}>
          <option value="ADMIN_FULL">全款退款（免手续费）</option>
          <option value="ADMIN_CUSTOM">自定义退款金额</option>
        </select>
      </label>}
      <p className="text-sm text-on-surface-variant">选择乘车人后自动计算退款金额，填写原因并确认后才提交申请。</p>
      {feePolicy === 'ADMIN_FULL' && <p className="rounded-xl bg-primary/10 p-4 text-sm text-primary">所选票券按实付票款全额原路退回，手续费为 0。其他票券保留。</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button className={secondaryButton} disabled={busy || !available.length} onClick={() => {
          setMessage('');
          setTickets(available.map(ticket => ticket.id));
          setConfirming(false);
        }}>全选可退票</button>
        <button className={secondaryButton} disabled={busy || !tickets.length} onClick={() => {
          setMessage('');
          setTickets([]);
          setQuote(undefined);
          setConfirming(false);
        }}>取消全选</button>
        <span className="text-sm">已选 {tickets.length} 张 / 可选 {available.length} 张</span>
      </div>
      <div className="flex flex-wrap gap-3">{available.map(ticket => <label key={ticket.id} className="flex items-center gap-2 rounded-lg border border-outline-variant p-3 text-sm">
        <input type="checkbox" checked={tickets.includes(ticket.id)} disabled={busy} onChange={event => {
          setMessage('');
          setTickets(old => event.target.checked ? [...old, ticket.id] : old.filter(id => id !== ticket.id));
          setQuote(undefined);
          setConfirming(false);
        }} />{ticket.nameMasked} · {(ticket.careRefundedFen ?? 0) > 0
          ? '可退 ' + money(ticket.refundableFen ?? ticket.unitFareFen) + '（原票 ' + money(ticket.unitFareFen) + '）'
          : money(ticket.unitFareFen)}
      </label>)}</div>
      {custom && <div className={panel + ' space-y-2'}>
        <p>所选票可退余额 {money(paid)}，可填范围 ¥0.01 ～ {money(paid)}</p>
        <label className="block text-sm">自定义退款金额（元）
          <input className={field} inputMode="decimal" value={amount} disabled={busy} onChange={event => {
            setAmount(event.target.value);
            setConfirming(false);
            setMessage('');
          }} />
        </label>
        {customAmountFen === undefined ? <p className="text-error">请输入范围内的金额，最多两位小数。</p>
          : <p>手续费差额 {money(paid - customAmountFen)}</p>}
      </div>}
      <label className="block space-y-2 text-sm">申请原因<input className={field} maxLength={200} disabled={busy} value={reason} onChange={event => {
        setMessage('');
        setReason(event.target.value);
        setConfirming(false);
      }} /></label>
      {quoteKey && !quote && <div aria-live="polite" className="text-sm">
        {quoteError ? <><span className="text-error">{quoteError}</span>{' '}
          <button className={secondaryButton} disabled={busy} onClick={() => setRetry(n => n + 1)}>重新试算</button>
        </> : '正在核对可退金额…'}
      </div>}
      {quote && <div className="space-y-4">
        <BusinessTable headings={['乘车人', '票款', '手续费', '应退']}>
          {quote.lines.map(line => <tr key={line.ticketId}><td>{line.nameMasked}</td><td>{money(line.paidFen)}</td><td>{money(line.feeFen)}</td><td>{money(line.refundFen)}</td></tr>)}
        </BusinessTable>
        <p>合计应退 {money(quote.amountFen)}，手续费 {money(quote.feeFen)}。</p>
        {!confirming && <button className={primaryButton} disabled={busy || !reason.trim()} onClick={() => setConfirming(true)}>
          {feePolicy === 'ADMIN_FULL' ? '全款退款（免手续费）' : '核对并申请退款'}
        </button>}
        {confirming && <div role="alert" className="space-y-4 rounded-xl border border-amber-500/50 bg-amber-500/10 p-5">
          <p className="font-semibold">请再次确认：退回所选 {quote.lines.length} 张票，共 {money(quote.amountFen)}</p>
          <p>{adminRefundLabel(feePolicy) || '按退票规则退款'} · 退回 {money(quote.amountFen)} · 手续费 {money(quote.feeFen)}</p>
          <p className="break-words">退款原因：{reason.trim()}</p>
          <p className="text-sm">提交后需在退款管理审核并确认原路退款。</p>
          <button className={secondaryButton} disabled={busy} onClick={() => setConfirming(false)}>返回核对</button>
          <button className={primaryButton} disabled={busy || !reason.trim()} onClick={() => void run(async () => {
            const body: NonNullable<typeof pending> = {
              ...policyInput, requestKey: crypto.randomUUID(), priceToken: quote.priceToken,
              ticketIds: tickets, reason: reason.trim(),
            };
            sessionStorage.setItem(storage, JSON.stringify(body));
            setPending(body);
            await apply(body);
          })}>确认金额并提交退票申请</button>
        </div>}
      </div>}
    </section>}
    {detail.canCare && <Link className={secondaryButton + ' inline-flex items-center'} to={'/admin/journey-care?order=' + encodeURIComponent(detail.id)}>办理途中异常售后</Link>}
  </div>;
}
