import { useEffect, useRef, useState } from 'react';
import { ApiError, type StaffApi } from '@/lib/longao/staff-api';
import type { Catalog, CatalogItem, Kind } from '@/lib/longao/types';
import { BusinessModal, field, primaryButton, secondaryButton } from '@/components/BusinessUI';

export type DeleteEntry = {
  key: string; action: 'delete'; kind: Kind; target: string; version: number; reason: string;
};
type Props = {
  item?: CatalogItem; label?: string; kind: DeleteEntry['kind']; pending?: DeleteEntry; api: StaffApi; storageKey: string;
  persist(entry: DeleteEntry): void; clearPending(expectedKey: string): boolean; close(): void;
  finish(message: string, catalog?: Catalog): void;
};

export function StationDeleteModal({ item, label, kind, pending, api, storageKey, persist, clearPending, close, finish }: Props) {
  const subject = { routes: '线路', stations: '站点', trips: '班次' }[pending?.kind ?? kind];
  const isTrip = subject === '班次';
  const displayName = label || (item && 'name' in item && item.name) || '当前' + subject;
  const [reason, setReason] = useState(pending?.reason ?? ('清理无效/测试' + subject));
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const epoch = useRef(0);
  useEffect(() => {
    lock.current = false;
    setBusy(false);
    setRetry(false);
    const generation = epoch;
    return () => { generation.current++; };
  }, [api, storageKey]);

  const validReason = reason.trim().length > 0 && [...reason].length <= 200
    && !Array.from(reason).some(c => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159));

  async function act(mode: 'submit' | 'lookup' | 'retry') {
    if (lock.current || (mode === 'submit' && (pending || !item || !validReason))) return;
    if (mode !== 'submit' && !pending) return;
    const entry: DeleteEntry = pending ?? { action: 'delete', kind, target: item!.id,
      key: crypto.randomUUID(), version: item!.version, reason: reason.trim() };
    lock.current = true;
    const generation = epoch.current;
    const current = () => generation === epoch.current;
    setBusy(true);
    setMessage('');
    setRetry(false);
    try {
      if (!pending) persist(entry);
      if (mode === 'lookup') {
        const query = new URLSearchParams({ action: 'delete', kind: entry.kind, target: entry.target });
        await api.request('/admin/catalog/results/' + encodeURIComponent(entry.key) + '?' + query);
      } else {
        await api.request('/admin/catalog/' + entry.kind + '/' + encodeURIComponent(entry.target) + '/delete', 'POST',
          { version: entry.version, reason: entry.reason }, entry.key);
      }
      if (!current()) return;
      if (!clearPending(entry.key)) return;
      let catalog: Catalog;
      try { catalog = await api.request<Catalog>('/admin/catalog'); }
      catch {
        if (current()) finish(subject + '已删除，但目录刷新失败，请手动刷新');
        return;
      }
      if (current()) finish(subject + '已删除', catalog);
    } catch (error) {
      if (!current()) return;
      if (mode === 'lookup' && error instanceof ApiError && error.status === 404) {
        setRetry(true);
        setMessage('暂未查到上次删除记录（原请求未生效）。可点「用原请求重试」，或点「放弃本次删除并解锁」恢复操作。');
      } else {
        if (mode !== 'lookup' && error instanceof ApiError && [400, 404, 409, 422].includes(error.status)
          && ['BUSINESS_REJECTED', 'INVALID_REQUEST', 'RESOURCE_NOT_FOUND', 'IDEMPOTENCY_MISMATCH', 'VERSION_CONFLICT'].includes(error.code)) {
          clearPending(entry.key);
        }
        const detail = error instanceof Error ? error.message : '操作未完成，请核对原结果';
        const uncertain = !(error instanceof ApiError) || error.status === 0 || error.status === 408 || error.status >= 500;
        setMessage(mode !== 'lookup' && uncertain
          ? detail + ' 请点「核对删除结果」确认是否已生效。若未查到记录，可用原请求重试。也可直接放弃本次删除并解锁。'
          : detail);
      }
    } finally {
      if (current()) {
        lock.current = false;
        setBusy(false);
      }
    }
  }
  return <BusinessModal title={'删除' + subject} close={() => { if (!lock.current) close(); }}>
    <p>确认删除{subject}「{displayName}」？{subject === '线路' && '删除后将从列表与排班中永久隐藏，历史订单仍保留原线路名。'}</p>
    {isTrip && <p>确认后将永久删除这条班次记录。线路和站点需分别处理。</p>}
    <label>删除原因<input className={field} maxLength={200} value={reason} disabled={busy || !!pending}
      onChange={event => setReason(event.target.value)} /></label>
    {message && <p role="alert" className="text-error">{message}</p>}
    <div className="flex flex-wrap gap-3">
      {pending ? <>
        <button className={primaryButton} disabled={busy} onClick={() => void act('lookup')}>核对删除结果</button>
        {retry && <button className={secondaryButton} disabled={busy}
          onClick={() => void act('retry')}>用原请求重试</button>}
        <button className={secondaryButton} disabled={busy} onClick={() => {
          if (!lock.current && clearPending(pending.key)) close();
        }}>放弃本次删除并解锁</button>
      </> : <button className={primaryButton} disabled={busy || !item || !validReason}
        onClick={() => void act('submit')}>确认删除</button>}
      <button className={secondaryButton} disabled={busy} onClick={close}>关闭</button>
    </div>
  </BusinessModal>;
}
