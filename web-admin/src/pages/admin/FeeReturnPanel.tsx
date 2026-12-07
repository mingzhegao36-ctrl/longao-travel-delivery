import { useState } from 'react';
import { money, status, type RefundDetail } from '@/lib/longao/types';
import { reasonError } from '@/lib/longao/refund-form';
import { field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';

interface Props {
  detail: RefundDetail;
  disabled: boolean;
  open: (id: string) => void;
  submit: (action: string, body: object) => void;
}
export default function FeeReturnPanel({ detail, disabled, open, submit }: Props) {
  const [editing, setEditing] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const data = detail.feeReturn;
  if (!data) return null;
  const { refund } = detail;
  if (refund.kind === 'ADMIN_FEE_RETURN' && refund.state === 'APPROVED') return <section className={panel}>
    <label className="block">已在微信商户平台退过这笔手续费？填写对应退款单号
      <input className={field} value={reference} maxLength={64} disabled={disabled}
        onChange={e => setReference(e.target.value)} /></label>
    <button className={secondaryButton} disabled={disabled || !reference.trim()}
      onClick={() => submit('register-fee-receipt', { reference: reference.trim(), version: refund.version, amountFen: refund.amountFen })}>
      核对并登记已退款</button>
  </section>;
  if (!data.lines.length && !data.children.length) return null;
  const selected = data.lines.filter(l => ids.includes(l.ticketId));
  const total = selected.reduce((sum, l) => sum + l.feeFen, 0);
  return <section className={panel + ' space-y-3'}>
    {data.children.map(child => <button key={child.id} className={secondaryButton} disabled={disabled}
      onClick={() => open(child.id)}>查看补退单 · {money(child.amountFen)} · {status(child.state)}</button>)}
    {!!data.lines.length && !editing && <button className={secondaryButton} disabled={disabled}
      onClick={() => setEditing(true)}>补退手续费</button>}
    {!!data.lines.length && editing && <>
      <fieldset disabled={disabled}><legend>选择补退票券</legend>{data.lines.map(line =>
        <label key={line.ticketId} className="block py-1">
          <input type="checkbox" checked={ids.includes(line.ticketId)} onChange={e => setIds(e.target.checked
            ? [...ids, line.ticketId] : ids.filter(id => id !== line.ticketId))} />
          {' '}{line.nameMasked} · 票号尾号 {line.ticketId.slice(-6)} · 手续费 {money(line.feeFen)}
        </label>)}</fieldset>
      <label className="block">补退原因<input className={field} maxLength={200} value={reason} disabled={disabled}
        onChange={e => setReason(e.target.value)} /></label>
      <p>核准后，请打开补退单核对并执行原路退款。</p>
      <button className={primaryButton} disabled={disabled || !total || !!reasonError(reason)}
        onClick={() => submit('fee-return', { ticketIds: selected.map(l => l.ticketId), amountFen: total,
          version: refund.version, reason: reason.trim() })}>核准补退 {money(total)}</button>
    </>}
  </section>;
}
