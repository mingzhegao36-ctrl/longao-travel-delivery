import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import type { Order, OrderDetail, Page } from '@/lib/longao/types';
import { money, status, chinaTime, orderEventLabel } from '@/lib/longao/types';
import { StatusBadge, StatusBanner, actionLinkButton, BusinessHeading, BusinessModal, BusinessTable, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';
import OrderActions from './OrderActions';

export default function LongaoOrders() {
  const { api } = useLongaoAuth();
  const [rows, setRows] = useState<Order[]>([]);
  const [next, setNext] = useState('');
  const [truncated, setTruncated] = useState(false);
  const [params, setParams] = useSearchParams();
  const linkedId = params.get('id') || '';
  const [previousId, setPreviousId] = useState(linkedId);
  const [filters, setFilters] = useState({ keyword: linkedId, id: linkedId, state: '', date: '' });
  const [query, setQuery] = useState(filters);
  if (previousId !== linkedId) {
    const incoming = { keyword: linkedId, id: linkedId, state: '', date: '' };
    setPreviousId(linkedId);
    setFilters(incoming);
    setQuery(incoming);
  }
  const [detail, setDetail] = useState<OrderDetail>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const epoch = useRef(0);
  const listEpoch = useRef(0);
  const detailEpoch = useRef(0);
  useEffect(() => {
    epoch.current++;
    listEpoch.current++;
    detailEpoch.current++;
    setRows([]);
    setDetail(undefined);
    setNext('');
    setTruncated(false);
    setError('');
    const epochRef = epoch;
    const listEpochRef = listEpoch;
    const detailEpochRef = detailEpoch;
    return () => {
      epochRef.current++;
      listEpochRef.current++;
      detailEpochRef.current++;
    };
  }, [api, query]);
  const load = useCallback(async (cursor = '') => {
    const generation = epoch.current;
    const request = ++listEpoch.current;
    setBusy(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (query.id) params.set('id', query.id);
      else if (query.keyword.trim()) params.set('q', query.keyword.trim());
      if (query.state) params.set('state', query.state);
      if (query.date) params.set('date', query.date);
      if (cursor) params.set('cursor', cursor);
      const value = await api.request<Page<Order> & { truncated?: boolean }>('/admin/orders?' + params);
      if (generation !== epoch.current || request !== listEpoch.current) return;
      setRows(old => cursor ? [...old, ...value.items] : value.items);
      setNext(value.nextCursor || '');
      setTruncated(value.truncated === true);
    } catch (err) {
      if (generation === epoch.current && request === listEpoch.current) {
        setError(err instanceof Error ? err.message : '订单读取失败');
      }
    } finally {
      if (generation === epoch.current && request === listEpoch.current) setBusy(false);
    }
  }, [api, query]);
  useEffect(() => { void load(); }, [load]);
  async function open(id: string) {
    const generation = epoch.current;
    const request = ++detailEpoch.current;
    setBusy(true);
    try {
      const value = await api.request<OrderDetail>('/admin/orders/' + encodeURIComponent(id));
      if (generation === epoch.current && request === detailEpoch.current) setDetail(value);
    } catch (err) {
      if (generation === epoch.current && request === detailEpoch.current) {
        setError(err instanceof Error ? err.message : '详情读取失败');
      }
    } finally {
      if (generation === epoch.current && request === detailEpoch.current) setBusy(false);
    }
  }
  function resetFilters() {
    if (linkedId) {
      setParams({}, { replace: true });
      return;
    }
    const cleared = { keyword: '', id: '', state: '', date: '' };
    setFilters(cleared);
    setQuery(cleared);
  }
  return <>
    <BusinessHeading title="订单管理" description="查询直通车订单、乘车票券与支付状态。">
      <button className={secondaryButton} disabled={busy} onClick={() => void load()}>刷新订单</button>
    </BusinessHeading>
    <form className={`${panel} mb-6 flex flex-wrap items-end gap-4`} onSubmit={event => { event.preventDefault(); setQuery({ ...filters }); }}>
      <label className="block min-w-52 flex-1 space-y-2 text-xs font-medium text-on-surface-variant"><span>搜索订单</span><input className={field} value={filters.keyword} onChange={event => setFilters({ ...filters, keyword: event.target.value, id: '' })} placeholder="输入订单号、手机号或乘客姓名" /></label>
      <label className="block min-w-40 space-y-2 text-xs font-medium text-on-surface-variant"><span>订单状态</span><select className={field} value={filters.state} onChange={event => setFilters({ ...filters, state: event.target.value })}>
        <option value="">全部状态</option>
        {['SUBMITTED', 'PAID', 'CANCELLED', 'EXPIRED', 'REVIEW'].map(value =>
          <option key={value} value={value}>{status(value)}</option>)}
      </select></label>
      <label className="block space-y-2 text-xs font-medium text-on-surface-variant"><span>下单日期</span>
        <input type="date" className={field} value={filters.date} onChange={event => setFilters({ ...filters, date: event.target.value })} />
      </label>
      <button className={primaryButton} disabled={busy}>查询订单</button>
      <button type="button" className={secondaryButton} onClick={resetFilters}
        disabled={busy || !(filters.keyword || filters.state || filters.date || query.keyword || query.state || query.date || linkedId)}>重置</button>
    </form>
    {error && <StatusBanner tone="error" className="mb-4">{error}</StatusBanner>}
    <BusinessTable headings={['商户订单号 / 微信支付交易单号', '线路 / 发车', '人数', '票款', '订单 / 支付', '操作']} empty={!rows.length ? busy ? '正在读取…' : truncated ? '本次扫描范围内暂无匹配订单' : '暂无匹配订单' : undefined}>
      {rows.map(row => <tr key={row.id} className="whitespace-nowrap">
        <td className="font-mono text-sm">
          <p className="font-semibold select-all">{row.orderNo}</p>
          {row.transactionId && <p className="mt-1 select-all text-on-surface-variant">{row.transactionId}</p>}
        </td>
        <td>{row.routeName}<small className="mt-1 block tabular-nums text-on-surface-variant">{chinaTime(row.departureAt)}</small></td>
        <td className="tabular-nums">{row.passengerCount}</td>
        <td className="font-semibold tabular-nums">{money(row.amountDueFen)}
          {row.refundedFen > 0 && <small className="mt-1 block text-on-surface-variant">已退 {money(row.refundedFen)}</small>}</td>
        <td><div className="flex flex-wrap gap-1.5">
          <StatusBadge state={row.status} dot>{status(row.status)}</StatusBadge>
          <StatusBadge state={row.paymentStatus}>{status(row.paymentStatus)}</StatusBadge>
          {row.refundedFen > 0 && <StatusBadge tone="info">
            {(row.amountDueFen > 0 && row.refundedFen >= row.amountDueFen) || row.inventoryStatus === 'RELEASED' ? '已全退' : '部分已退'}
          </StatusBadge>}
        </div></td>
        <td><button className={actionLinkButton} disabled={busy} onClick={() => void open(row.id)}>查看详情</button></td>
      </tr>)}
    </BusinessTable>
    {truncated && <p className="mt-4 text-sm text-on-surface-variant">
      当前已扫描部分订单；若未找到目标订单，请配合订单状态或下单日期缩小范围，或点加载更多继续查找。
    </p>}
    {next && <button className={secondaryButton + ' mt-5'} disabled={busy} onClick={() => void load(next)}>加载更多</button>}
    {detail && <BusinessModal title="订单详情" close={() => { detailEpoch.current++; setDetail(undefined); setBusy(false); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className={panel}>
          <p className="text-sm text-on-surface-variant">商户订单号</p>
          <p className="mt-1 select-all break-all font-mono">{detail.orderNo}</p>
          {detail.transactionId && <>
            <p className="mt-3 text-sm text-on-surface-variant">微信支付交易单号</p>
            <p className="mt-1 select-all break-all font-mono">{detail.transactionId}</p>
          </>}
        </div>
        <div className={panel}><p className="text-sm text-on-surface-variant">票款 / 已退款</p><p className="mt-2 text-xl">{money(detail.amountDueFen)} / {money(detail.refundedFen)}</p></div></div>
      <p>{detail.routeName} · {chinaTime(detail.departureAt)}</p><p>订单：{status(detail.status)} · 支付：{status(detail.paymentState)} · 库存：{status(detail.inventoryStatus)}</p>
      <p>联系人：{detail.contact.nameMasked} · {detail.contact.phoneMasked}</p>
      <BusinessTable headings={['乘车人', '票券状态', '票价']} empty={!detail.tickets.length ? '暂无已出票票券' : undefined}>{detail.tickets.map(ticket => <tr key={ticket.id}><td>{ticket.nameMasked}</td><td><StatusBadge state={ticket.state}>{status(ticket.state)}</StatusBadge></td><td className="whitespace-nowrap tabular-nums">{money(ticket.unitFareFen)}</td></tr>)}</BusinessTable>
      {detail.paymentReceipt && <p>到账：{money(detail.paymentReceipt.amountFen)} · {chinaTime(detail.paymentReceipt.paidAt)}{!detail.transactionId && ' · 微信支付交易单号尾号 ' + detail.paymentReceipt.transactionTail}</p>}
      {detail.rebookings?.map(item => <p key={item.refundId}>改签：{item.source.orderNo} → {item.target.orderNo} · {status(item.refundState)}</p>)}
      <details><summary className="cursor-pointer text-primary">操作记录</summary>{detail.events.map((event, index) => <p key={index} className="mt-2 text-sm">{chinaTime(event.created_at)} · {orderEventLabel(event.action)}</p>)}</details>
      <Link className={secondaryButton + ' inline-flex items-center justify-center'} to={'/admin/refunds?order=' + encodeURIComponent(detail.id)}>查看该订单退款</Link>
      <OrderActions key={detail.id} detail={detail} refresh={async () => {
        const generation = epoch.current;
        const request = detailEpoch.current;
        const value = await api.request<OrderDetail>('/admin/orders/' + detail.id);
        if (generation !== epoch.current || request !== detailEpoch.current) return;
        setDetail(value);
        await load();
      }} />
    </BusinessModal>}
  </>;
}
