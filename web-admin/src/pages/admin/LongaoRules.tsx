import { Link } from 'react-router-dom';
import { useCallback, useEffect, useState } from 'react';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ApiError } from '@/lib/longao/staff-api';
import type { Catalog, SaleSettings } from '@/lib/longao/types';
import { type BannerNotice, StatusBanner, BusinessHeading, field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';

export default function LongaoRules() {
  const { api } = useLongaoAuth();
  const [settings, setSettings] = useState<SaleSettings>();
  const [busy, setBusy] = useState(false);
  const [reloadReason, setReloadReason] = useState('');
  const [message, setMessage] = useState<BannerNotice>();
  const load = useCallback(async () => {
    setBusy(true);
    try {
      const result = await api.request<Catalog>('/admin/catalog');
      if (!result.saleSettings) throw new Error('未读取到票务规则');
      setSettings(result.saleSettings);
      setReloadReason('');
      setMessage(undefined);
    } catch (err) { setMessage({ tone: 'error', text: err instanceof Error ? err.message : '读取失败' }); }
    finally { setBusy(false); }
  }, [api]);
  useEffect(() => { void load(); }, [load]);
  return <>
    <BusinessHeading title="售票规则" description="售票、退票按乘客所选上车站的发车时间计算。"><div className="flex flex-wrap gap-2"><Link to="/admin/batch-schedules" className={secondaryButton}>去批量排班</Link><button className={secondaryButton} disabled={busy} onClick={() => void load()}>重新载入</button></div></BusinessHeading>
    {message && <StatusBanner tone={message.tone} className="mb-5">{message.text}</StatusBanner>}
    {reloadReason && <StatusBanner tone="error" className="mb-5">{reloadReason}</StatusBanner>}
    {settings && <form className={panel + ' max-w-3xl space-y-6'} onSubmit={async event => {
      event.preventDefault();
      if (busy || reloadReason) return;
      setBusy(true);
      setMessage(undefined);
      try {
        setSettings(await api.request('/admin/catalog/sale-settings', 'POST', settings));
        setMessage({ tone: 'info', text: '售票规则已保存' });
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setReloadReason('规则已被更新，请点重新载入获取最新版本。');
        } else {
          setMessage({ tone: 'error', text: err instanceof Error ? err.message : '保存失败' });
          if (!(err instanceof ApiError) || err.status === 0 || err.status === 408 || err.status >= 500) {
            setReloadReason('保存结果尚未确定，请点击重新载入核对最新规则。');
          }
        }
      } finally {
        setBusy(false);
      }
    }}>
      {([
        ['presaleDays', '预售天数', '天', 1, 21, '含今天，最多开放 21 个自然日'],
        ['cutoffMinutes', '提前停售', '分钟', 0, 1440, '各上车站分别停售，始发后仍可售后续区间'],
        ['batchLimit', '单次排班上限', '班', 1, 1000, '每次批量排班可发布的班次数'],
      ] as const).map(([key, label, unit, min, max, hint]) => <label key={key}
        className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-outline-variant/40 bg-surface p-4">
        <span><span className="block font-semibold">{label}</span><small className="mt-1 block text-on-surface-variant">{hint}</small></span>
        <span className="flex items-center gap-3 whitespace-nowrap">
          <input type="number" disabled={busy || !!reloadReason} required min={min} max={max} className={field + ' max-w-32 tabular-nums'}
            value={settings[key]} onChange={event => setSettings({ ...settings, [key]: Number(event.target.value) })} />{unit}
        </span>
      </label>)}
      <div className="rounded-xl bg-primary/5 p-4 text-sm leading-6">
        <h2 className="font-semibold">乘客购票与退票</h2>
        <p>每单最多 5 人。乘车日未满 3 岁半价，满 3 岁全价，儿童须由年满 18 岁的成人同行。</p>
        <p>原上车站发车前，未核销的车票填写退票原因后可全额原路退回。发车时及之后不可退。</p>
        <p>可按乘车人退票。退掉最后一名陪同成人时须同时退掉全部儿童票。退款成功后仅释放对应区间座位。</p>
      </div>
      <button className={primaryButton} disabled={busy || !!reloadReason}>保存规则</button>
    </form>}
  </>;
}
