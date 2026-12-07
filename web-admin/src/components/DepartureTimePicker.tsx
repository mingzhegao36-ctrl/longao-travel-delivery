import { useEffect, useRef, useState } from 'react';
import { field, secondaryButton } from '@/components/BusinessUI';

const periods = [['上午', 6], ['下午', 12], ['晚上', 18], ['凌晨', 0]] as const;
const active = 'bg-blue-700 text-white dark:bg-blue-800 dark:text-white';
const inactive = 'border border-slate-300 bg-white text-slate-800';

export default function DepartureTimePicker({ times, onChange }: { times: string[]; onChange: (times: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(30);
  const [exact, setExact] = useState('');
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  function finish() {
    setOpen(false);
    trigger.current?.focus();
  }
  useEffect(() => {
    const root = wrapper.current;
    if (!open || !root) return;
    const doc = root.ownerDocument;
    function outside(event: PointerEvent) {
      if (!event.composedPath().includes(root!)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') finish();
    }
    doc.addEventListener('pointerdown', outside);
    doc.addEventListener('keydown', escape);
    return () => {
      doc.removeEventListener('pointerdown', outside);
      doc.removeEventListener('keydown', escape);
    };
  }, [open]);

  function toggle(time: string) {
    onChange(times.includes(time) ? times.filter(t => t !== time) : [...times, time].sort());
  }
  function addExact() {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(exact)) return;
    if (!times.includes(exact)) onChange([...times, exact].sort());
    setExact('');
  }

  return <fieldset className="min-w-0 space-y-3">
    <legend className="text-sm font-semibold">每天发车时刻（北京时间）</legend>
    {times.length > 0 && <div className="flex flex-wrap items-center gap-2">
      {times.map(time => <button type="button" key={time} aria-label={'移除 ' + time} onClick={() => toggle(time)}
        className={'rounded-full px-3 py-1 text-sm font-medium tabular-nums ' + active}>{time} ×</button>)}
      {times.length > 1 && <button type="button" className="px-2 py-1 text-sm underline" onClick={() => onChange([])}>清空</button>}
    </div>}
    <div className="relative max-w-lg" ref={wrapper}>
      <button ref={trigger} type="button" className={secondaryButton} aria-expanded={open} onClick={() => setOpen(!open)}>
        ＋ 选择发车时刻（已选 {times.length}）<span aria-hidden="true">{open ? ' ▴' : ' ▾'}</span>
      </button>
      {open && <div className="absolute inset-x-0 top-full z-30 mt-1 space-y-3 rounded-xl border bg-white p-3 shadow-lg">
        <div className="flex gap-2">{[30, 15].map(n => <button key={n} type="button" aria-pressed={step === n}
          className={'rounded-lg px-3 py-1.5 text-sm ' + (step === n ? active : inactive)} onClick={() => setStep(n)}>每 {n} 分钟</button>)}</div>
        <div className="max-h-[min(38vh,22rem)] space-y-3 overflow-y-auto overscroll-contain">
          {periods.map(([label, start]) => <fieldset key={label}>
            <legend className="mb-1 text-sm font-semibold">{label}</legend>
            <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">{Array.from({ length: 360 / step }, (_, index) => {
              const minutes = start * 60 + index * step;
              const time = String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
              const selected = times.includes(time);
              return <button type="button" key={time} aria-pressed={selected} onClick={() => toggle(time)}
                className={'rounded-md py-1.5 text-sm tabular-nums ' + (selected ? active : inactive)}>{time}</button>;
            })}</div>
          </fieldset>)}
        </div>
        <div className="flex flex-wrap items-end gap-2 border-t pt-2">
          <label className="text-sm">其他精确时刻<input type="time" step={60} value={exact} className={field + ' max-w-36'}
            onChange={event => setExact(event.target.value)} onKeyDown={event => {
              if (event.key === 'Enter') { event.preventDefault(); addExact(); }
            }} /></label>
          <button type="button" className={secondaryButton} disabled={!exact} onClick={addExact}>添加</button>
          <button type="button" className={secondaryButton + ' ml-auto'} onClick={finish}>完成</button>
        </div>
      </div>}
    </div>
  </fieldset>;
}
