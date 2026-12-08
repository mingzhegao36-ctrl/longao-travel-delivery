import { localDay } from './bus-directory-labels';
import { useState } from 'react';

export default function ServiceCalendar({ dates, onChange, multiple, onMonth, initialMonth, counts = {} }: {
  dates: string[];
  onChange: (dates: string[]) => void;
  multiple?: boolean;
  initialMonth?: string;
  onMonth?: (value: string) => void;
  counts?: Record<string, number>;
}) {
  const [month, setMonth] = useState((initialMonth || dates[0] || localDay()).slice(0, 7));
  function switchMonth(value: string) {
    setMonth(value);
    onMonth?.(value);
  }
  const start = new Date(month + '-01T00:00:00Z');
  const shift = (n: number) => new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + n, 1));
  const days = Array.from({ length: (shift(1).getTime() - start.getTime()) / 86400000 },
    (_, i) => month + '-' + String(i + 1).padStart(2, '0'));
  const today = localDay();
  const available = days.filter(date => date >= today);
  const selected = new Set(dates);
  const all = available.length > 0 && available.every(day => selected.has(day));
  return <section className="bus-calendar" aria-label="发车日历">
    <div className="monthbar"><div className="monthnav"><button type="button" aria-label="上个月" onClick={() => switchMonth(shift(-1).toISOString().slice(0, 7))}>‹</button>
      <input type="month" aria-label="选择年月" value={month} onChange={e => {
        if (/^\d{4}-\d{2}$/.test(e.target.value)) switchMonth(e.target.value);
      }} />
      <button type="button" aria-label="下个月" onClick={() => switchMonth(shift(1).toISOString().slice(0, 7))}>›</button></div><div className="group">
      {multiple && <button type="button" disabled={!available.length} onClick={() => onChange(all
        ? dates.filter(d => !available.includes(d)) : [...new Set([...dates, ...available])].sort())}>
        {all ? '取消本月' : '全选本月'}</button>}
      {!multiple && <>
        <button type="button" onClick={() => { switchMonth(today.slice(0, 7)); onChange([today]); }}>今天</button>
        <button type="button" onClick={() => onChange([])}>整月班次</button>
      </>}
      {multiple && <button type="button" onClick={() => onChange(dates.filter(date => !date.startsWith(month)))}>清空本月</button>}
    </div></div>
    <div className={'weekgrid calendar ' + (multiple ? 'multi' : 'single')}>{['一','二','三','四','五','六','日'].map(d => <span key={d}>周{d}</span>)}
      {Array.from({ length: (start.getUTCDay() + 6) % 7 }, (_, i) => <span key={'blank' + i} />)}
      {days.map((date, i) => <button key={date} className={'calday ' + (selected.has(date) ? 'ison ' : '') + (date === today ? 'today' : '')} type="button" aria-label={date} aria-pressed={selected.has(date)}
        disabled={multiple && date < today} onClick={() => onChange(multiple
          ? selected.has(date) ? dates.filter(d => d !== date) : [...dates, date].sort() : [date])}>
        <b>{i + 1}</b>{!!counts[date] && <small>{counts[date]} 班</small>}
      </button>)}
    </div>
  </section>;
}
