import { useCallback, useEffect, useRef, useState } from 'react';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ApiError } from '@/lib/longao/staff-api';
import {
  BusinessHeading, BusinessTable, BusinessModal, StatusBanner, field, panel, primaryButton, secondaryButton, actionLinkButton,
} from '@/components/BusinessUI';
import { usePendingRequest } from './use-pending-request';

interface Rule {
  rule_kind: string;
  rule_value: number;
}
interface Partner extends Rule {
  id: string;
  name: string;
  kind: string;
  scene: string;
  active: number;
  version: number;
  last_scan_ms: number | null;
}
interface Ticket {
  ticket_id: string;
  version: number;
  ticketLabel: string;
  original_paid_fen: number;
  original_commission_fen: number;
  paid_fen: number;
  commission_fen: number;
  settled_fen: number;
  recovered_fen: number;
  status: string;
  action?: string;
  amount?: number;
}
interface Order extends Rule {
  order_id: string;
  order_no: string;
  transactionId?: string;
  partner_name: string | null;
  route_name: string;
  from_name: string;
  to_name: string;
  departure_at: string;
  created_ms: number;
  tickets: Ticket[];
}
interface Summary {
  partner_id: string | null;
  orders_count: number;
  paid: number;
  net: number;
  waiting: number;
  pending: number;
  recovery: number;
}
interface Data {
  partners: Partner[];
  orders: Order[];
  totals: Summary[];
  more: boolean;
  matched: number;
  statuses: string[];
  partnerKinds: string[];
  ruleKinds: Record<string, string>;
}
type Change = { requestKey: string; action: string } & Record<string, unknown>;
const money = (fen = 0) => '¥' + (fen / 100).toFixed(2);
const rule = (row: Rule) => row.rule_kind === 'pct' ? row.rule_value / 100 + '%' : money(row.rule_value) + ' / 张';
const time = (value: number | string) => new Date(typeof value === 'number' || /^\d+$/.test(value)
  ? Number(value) : value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });

export default function Partners() {
  const { api, me } = useLongaoAuth();
  const [data, setData] = useState<Data>();
  const [partner, setPartner] = useState('');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [orderNo, setOrderNo] = useState('');
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');
  const [editing, setEditing] = useState<Partner | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [codeImage, setCodeImage] = useState<{
    name: string; src: string; file: string; version: string;
  }>();
  const [ruleKind, setRuleKind] = useState('');
  const { pending, persist, clear } = usePendingRequest<Change>('partners.' + me.principal.staffId, x => x.requestKey);
  const epoch = useRef(0);
  const load = useCallback(async () => {
    const id = ++epoch.current;
    const query = '?partner=' + encodeURIComponent(partner) + '&page=' + page
      + (status ? '&status=' + encodeURIComponent(status) : '')
      + (orderNo ? '&orderNo=' + encodeURIComponent(orderNo) : '');
    try {
      const result = await api.request<Data>('/admin/partners' + query);
      if (epoch.current === id) setData(result);
    } catch (e) {
      if (epoch.current === id) throw e;
    }
  }, [api, partner, page, status, orderNo]);
  useEffect(() => {
    setError('');
    setData(undefined);
    void load().catch(e => setError(e.message));
  }, [load]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作未完成');
    } finally {
      setBusy(false);
    }
  }

  function save(action: string, fields: Record<string, unknown>, retry?: Change) {
    void run(async () => {
      const body = retry || { ...fields, action, requestKey: crypto.randomUUID() };
      persist(body);
      try {
        await api.request('/admin/partners', 'POST', body);
      } catch (e) {
        if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408) clear(body);
        throw e;
      }
      if (!clear(body)) return;
      setEditing(undefined);
      await load();
    });
  }

  function download(p: Partner) {
    void run(async () => {
      const result = await api.request<{ imageDataUrl: string; id: string; scene: string; envVersion: string }>(
        '/admin/partners/code', 'POST', { id: p.id, scene: p.scene },
      ).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 409) {
          throw Error('代理状态或邀请码已变化，请刷新列表后重试。');
        }
        if (error instanceof ApiError && error.status >= 500) {
          throw Error('微信小程序码暂时无法生成，请稍后重试。若持续失败，请检查微信出码配置和网络连接。');
        }
        throw error;
      });
      if (result.id !== p.id || result.scene !== p.scene) throw Error('码与代理不一致，已停止下载');
      const format = /^data:image\/(jpeg|png);base64,/.exec(result.imageDataUrl)?.[1];
      if (!format) throw Error('小程序码图片格式无效');
      const version = result.envVersion === 'trial' ? '体验版' : result.envVersion === 'develop' ? '开发版' : '正式版';
      const link = document.createElement('a');
      link.href = result.imageDataUrl;
      link.download = [p.name, p.scene, result.envVersion].join('-') + (format === 'jpeg' ? '.jpg' : '.png');
      setCodeImage({ name: p.name, src: result.imageDataUrl, file: link.download, version });
      link.click();
    });
  }

  function select(id: string) {
    setOrderNo('');
    setDraft('');
    setStatus('');
    setPage(1);
    setPartner(id);
  }
  const locked = busy || !!pending;
  const list = data?.partners.filter(p => (!kind || p.kind === kind)
    && (p.name.includes(search.trim()) || p.scene.includes(search.trim()))) || [];
  const orders = data?.orders || [];
  const totals = data?.totals.filter(t => !partner || (t.partner_id || 'natural') === partner) || [];
  const total = (key: Exclude<keyof Summary, 'partner_id'>) => totals.reduce((n, t) => n + Number(t[key] || 0), 0);
  return <>
    <BusinessHeading title="代理返佣" description="扫码来源仅在本次会话生效。每张票按下单时的规则对账，登记不会发起转账。">
      <button className={primaryButton} disabled={locked || !data} onClick={() => {
        setEditing(null);
        setRuleKind(Object.keys(data!.ruleKinds)[0]);
      }}>新增代理</button>
    </BusinessHeading>
    {error && <StatusBanner tone="error">{error}</StatusBanner>}
    {codeImage && <BusinessModal title={codeImage.name + ' · ' + codeImage.version + '专属码'}
      close={() => setCodeImage(undefined)}>
      <div className="flex flex-col items-center gap-4 text-center">
        <img src={codeImage.src} alt={codeImage.name + '微信小程序码'}
          className="w-72 max-w-full rounded-xl bg-white p-2" />
        <p className="text-sm">可直接用微信扫码。如未自动下载，请点击保存或右键另存图片。</p>
        <a className={primaryButton} href={codeImage.src} download={codeImage.file}>保存图片</a>
      </div>
    </BusinessModal>}
    {pending && <section className={panel}>
      原操作待核对
      <button className={secondaryButton} disabled={busy} onClick={() => save(pending.action, {}, pending)}>核对原操作</button>
      <button className={secondaryButton} onClick={() => {
        clear(pending);
        void run(load);
      }}>放弃并解锁</button>
    </section>}
    {data && editing !== undefined && <form className={panel + ' mb-5 grid gap-4 md:grid-cols-3'} onSubmit={e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const values = { ruleKind, ruleValue: Math.round(Number(form.get('amount')) * 100) };
      if (editing) save('rule', { id: editing.id, version: editing.version, ...values });
      else save('create', { name: form.get('name'), kind: form.get('kind'), ...values });
    }} key={editing?.id || 'new'}>
      {editing ? <strong>{editing.name} · 新规则仅影响新订单</strong> : <>
        <label>商家名称<input name="name" className={field} required maxLength={32} /></label>
        <label>商家分类<select name="kind" className={field}>
          {data.partnerKinds.map(k => <option key={k}>{k}</option>)}
        </select></label>
      </>}
      <label>计佣方式<select className={field} value={ruleKind} onChange={e => setRuleKind(e.target.value)}>
        {Object.entries(data.ruleKinds).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select></label>
      <label>{ruleKind === 'pct' ? '返佣比例（%）' : '单张金额（元）'}
        <input className={field} type="number" name="amount" min="0" step="0.01" required
          max={ruleKind === 'pct' ? 100 : 999999.99} defaultValue={editing ? editing.rule_value / 100 : ''} />
      </label>
      <div className="flex items-end gap-3">
        <button className={primaryButton} disabled={locked}>保存</button>
        <button type="button" className={secondaryButton} onClick={() => setEditing(undefined)}>取消</button>
      </div>
    </form>}
    {data && <>
      <div className="mb-3 grid gap-3 md:grid-cols-3">
        <h2 className="text-xl font-bold">代理管理</h2>
        <input className={field} placeholder="核对邀请码或搜索商家" value={search} onChange={e => setSearch(e.target.value)} />
        <select className={field} value={kind} onChange={e => setKind(e.target.value)}>
          <option value="">全部分类</option>
          {data.partnerKinds.map(k => <option key={k}>{k}</option>)}
        </select>
      </div>
      <BusinessTable headings={['商家 / 分类', '邀请码 / 最近登录扫码', '返佣规则', '推广状态', '操作']}
        empty={!list.length ? '没有匹配的代理' : undefined}>
        {list.map(p => <tr key={p.id}>
          <td>{p.name} · {p.kind}</td>
          <td><code>{p.scene}</code><div>{p.last_scan_ms ? time(p.last_scan_ms) : '暂无扫码记录'}</div></td>
          <td>{rule(p)}</td>
          <td>{p.active ? '启用' : '已停用'}</td>
          <td>
            <button className={actionLinkButton} onClick={() => select(p.id)}>商家对账</button>
            <button className={actionLinkButton} disabled={!p.active || busy} onClick={() => download(p)}>下载专属码</button>
            <button className={actionLinkButton} disabled={locked} onClick={() => {
              setEditing(p);
              setRuleKind(p.rule_kind);
            }}>改规则</button>
            <button className={actionLinkButton} disabled={locked} onClick={() => {
              if (confirm('确认' + (p.active ? '停用' : '启用') + p.name + '的推广码？历史订单保持不变。')) {
                save('toggle', { id: p.id, active: !p.active, version: p.version });
              }
            }}>{p.active ? '停用' : '启用'}</button>
          </td>
        </tr>)}
      </BusinessTable>
      <div className="mt-8 mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold">推广订单与佣金</h2>
        <form className="flex gap-2" onSubmit={e => {
          e.preventDefault();
          setPage(1);
          setOrderNo(draft.trim());
        }}>
          <input className={field} aria-label="订单号" placeholder="完整商户订单号" maxLength={64}
            value={draft} onChange={e => setDraft(e.target.value)} />
          <button className={secondaryButton}>查询</button>
          {orderNo && <button className={actionLinkButton} type="button" onClick={() => {
            setOrderNo('');
            setDraft('');
            setPage(1);
          }}>清空</button>}
        </form>
        <select aria-label="佣金状态" className={field + ' max-w-xs'} value={status} onChange={e => {
          setStatus(e.target.value);
          setPage(1);
        }}>
          <option value="">全部佣金状态</option>
          {data.statuses.map(s => <option key={s}>{s}</option>)}
        </select>
        <select aria-label="订单来源" className={field + ' max-w-xs'} value={partner} onChange={e => select(e.target.value)}>
          <option value="">全部来源</option>
          <option value="natural">自然购票</option>
          {data.partners.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
        </select>
      </div>
      <p className="mb-2 text-sm text-on-surface-variant">
        所选来源共 {total('orders_count')} 单，金额汇总不受订单号和佣金状态筛选影响。
      </p>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        {Object.entries({
          '有效票款': total('paid'), '待核销佣金': total('waiting'), '待结算': total('pending'),
          '已结算净额': total('net'), '待冲回': total('recovery'),
        }).map(([label, amount]) => <div key={label} className={panel}>
          <p className="text-sm text-on-surface-variant">{label}</p>
          <strong className="text-xl tabular-nums">{money(amount)}</strong>
        </div>)}
      </div>
      <BusinessTable headings={['订单详情', '来源 / 规则快照', '区间 / 发车', '票款 · 佣金 / 状态']}
        empty={!orders.length ? '暂无订单' : undefined}>
        {orders.map(o => <tr key={o.order_id}>
          <td><details>
            <summary className="cursor-pointer text-primary">{time(o.created_ms)}</summary>
            <p className="mt-2 text-xs text-on-surface-variant">商户订单号</p>
            <p className="select-all break-all font-mono">{o.order_no}</p>
            {o.transactionId && <>
              <p className="mt-2 text-xs text-on-surface-variant">微信支付交易单号</p>
              <p className="select-all break-all font-mono">{o.transactionId}</p>
            </>}
            <p>{o.route_name}</p>
            {o.tickets.map(t => <div key={t.ticket_id} className="mt-2">
              <p>票号 {t.ticket_id} · {t.ticketLabel}</p>
              <p>出票时实付 {money(t.original_paid_fen)} · 原佣金 {money(t.original_commission_fen)}</p>
              <p>登记结算 {money(t.settled_fen)} · 已冲回 {money(t.recovered_fen)}</p>
            </div>)}
          </details></td>
          <td>{o.partner_name || '自然购票'}<div>{o.partner_name && rule(o)}</div></td>
          <td>{o.from_name} → {o.to_name}<div>{time(o.departure_at)}</div></td>
          <td>
            {!o.tickets.length && '未出票'}
            {o.tickets.map(t => <div key={t.ticket_id} className="flex flex-wrap items-center gap-2 py-1">
              <span>{money(t.paid_fen)} · {money(t.commission_fen)} / {t.status}</span>
              {t.action && <button className={actionLinkButton} disabled={locked} onClick={() => {
                const label = t.action === 'settle' ? '结算' : '冲回';
                if (confirm([o.partner_name, o.order_no, t.ticket_id, '确认已线下' + label + money(t.amount) + '？'].join('\n'))) {
                  save(t.action!, { id: t.ticket_id, version: t.version, amount: t.amount });
                }
              }}>登记{t.action === 'settle' ? '结算' : '冲回'} {money(t.amount)}</button>}
            </div>)}
          </td>
        </tr>)}
      </BusinessTable>
      <div className="mt-4 flex items-center justify-end gap-3">
        符合条件 {data.matched} 单 · 第 {page} 页
        <button disabled={page === 1 || busy} className={secondaryButton} onClick={() => setPage(page - 1)}>上一页</button>
        <button disabled={!data.more || busy} className={secondaryButton} onClick={() => setPage(page + 1)}>下一页</button>
      </div>
    </>}
  </>;
}
