import { useEffect, useRef, useState } from 'react';
import { field, primaryButton } from '@/components/BusinessUI';
import { longaoApi } from '@/lib/longao-api';
import { chinaTime } from '@/lib/longao/types';

interface Props {
  tripId: string;
  csrf: string;
  assignedDriver: string;
  stops: { id: string; name: string }[];
}

interface Ticket {
  qr: { size: number; data: number[] } | null;
  notice: string;
  ticketId: string;
  fromName: string;
  toName: string;
  departureAt: string;
  expiresAt: string;
}

export function CheckinRehearsalPanel(props: Props) {
  const scope = JSON.stringify([props.tripId, props.assignedDriver, props.stops.map(stop => stop.id)]);
  return <RehearsalForm key={scope} {...props} />;
}

function RehearsalForm({ tripId, csrf, assignedDriver, stops }: Props) {
  const [stationId, setStationId] = useState(stops[0]?.id ?? '');
  const [reason, setReason] = useState('测试模拟验票演练');
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<string | null>(null);
  const authorized = Boolean(assignedDriver && stops.length);
  useEffect(() => () => { request.current = null; }, []);

  async function issue() {
    if (!authorized || !stationId || !reason.trim() || request.current) return;
    const key = crypto.randomUUID();
    request.current = key;
    setBusy(true);
    setError('');
    setTicket(null);
    try {
      const result = await longaoApi<Ticket>('admin/checkin-rehearsals', {
        tripId, stationId, reason: reason.trim(),
      }, csrf, key);
      if (request.current === key) setTicket(result);
    } catch (cause) {
      if (request.current === key) setError(cause instanceof Error ? cause.message : '生成失败，请稍后重试');
    } finally {
      if (request.current === key) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  const qr = ticket?.qr;
  return <section className="mt-5 space-y-3 border-t border-outline-variant pt-5">
    <h3 className="font-semibold">0 元模拟验票（仅测试云演练）</h3>
    <p className="text-sm text-on-surface-variant">不扣费、不占座、不用于实际乘车；仅支持北京时间当天尚未发车的班次。</p>
    {authorized ? <div className="grid gap-3 sm:grid-cols-2">
      <label>上车站
        <select className={field} value={stationId} disabled={busy} onChange={e => {
          setStationId(e.target.value);
          setTicket(null);
          setError('');
        }}>
          {stops.map(stop => <option value={stop.id} key={stop.id}>{stop.name}</option>)}
        </select>
      </label>
      <label>演练原因
        <input className={field} value={reason} disabled={busy} maxLength={200} onChange={e => setReason(e.target.value)} />
      </label>
    </div> : <p>请先在上方保存核销司机和允许核销的站点，再生成模拟验票码</p>}
    <button type="button" className={primaryButton} disabled={!authorized || busy || !reason.trim()} onClick={issue}>
      {busy ? '正在生成…' : ticket ? '重新生成一张' : '生成 0 元模拟验票二维码'}
    </button>
    {error && <p role="alert" className="text-sm text-error">{error}</p>}
    {ticket && <div role="status" className="space-y-2 rounded-xl border bg-white p-4 text-sm text-black">
      {qr ? <svg role="img" aria-label="0元模拟验票二维码" width="220" height="220"
        className="mx-auto block h-auto max-w-full" viewBox={`-4 -4 ${qr.size + 8} ${qr.size + 8}`} shapeRendering="crispEdges">
        <rect x="-4" y="-4" width={qr.size + 8} height={qr.size + 8} fill="white" />
        <path fill="black" d={qr.data.map((cell, i) =>
          cell ? `M${i % qr.size} ${Math.floor(i / qr.size)}h1v1h-1z` : '').join('')} />
      </svg> : <p>此票已无可用二维码，可重新生成。</p>}
      <p>{ticket.notice}</p>
      <p className="break-all">票号：{ticket.ticketId}</p>
      <p>{ticket.fromName} → {ticket.toName}</p>
      <p>发车时间：{chinaTime(ticket.departureAt)}</p>
      <p>有效至：{chinaTime(ticket.expiresAt)}</p>
    </div>}
  </section>;
}
