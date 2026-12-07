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
    <BusinessHeading title="售票规则" description="统一设置小程序预售窗口、停售时间与排班上限。"><div className="flex flex-wrap gap-2"><Link to="/admin/batch-schedules" className={secondaryButton}>去批量排班</Link><button className={secondaryButton} disabled={busy} onClick={() => void load()}>重新载入</button></div></BusinessHeading>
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
        ['presaleDays', '预售天数', '天', 1, 366, '乘客可提前购票的天数'],
        ['cutoffMinutes', '提前停售', '分钟', 0, 1440, '发车前停止售票的时间'],
        ['batchLimit', '单次排班上限', '班', 1, 1000, '每次批量排班可发布的班次数'],
      ] as const).map(([key, label, unit, min, max, hint]) => <label key={key}
        className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-outline-variant/40 bg-surface p-4">
        <span><span className="block font-semibold">{label}</span><small className="mt-1 block text-on-surface-variant">{hint}</small></span>
        <span className="flex items-center gap-3 whitespace-nowrap">
          <input type="number" disabled={busy || !!reloadReason} required min={min} max={max} className={field + ' max-w-32 tabular-nums'}
            value={settings[key]} onChange={event => setSettings({ ...settings, [key]: Number(event.target.value) })} />{unit}
        </span>
      </label>)}
      <button className={primaryButton} disabled={busy || !!reloadReason}>保存规则</button>
    </form>}
  </>;
}
