import { useState } from 'react';
import { Plus } from 'lucide-react';

const commonTimes = ['06:30','07:30','08:00','09:00','10:00','11:30','13:30','15:00','17:00'];
export default function DepartureTimePicker({ times, onChange }: { times: string[]; onChange(value: string[]): void }) {
  const [exact, setExact] = useState('');
  const [extra, setExtra] = useState<string[]>([]);
  const options = [...new Set([...commonTimes, ...extra, ...times])].sort();
  function add() {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(exact)) return;
    setExtra(old => [...new Set([...old, exact])]);
    onChange([...new Set([...times, exact])].sort());
    setExact('');
  }
  return <section className="section"><h3>每日发车时刻</h3><div className="group">
    {options.map(t => <button key={t} type="button" aria-pressed={times.includes(t)} className={'small chip ' + (times.includes(t) ? 'on' : '')}
      onClick={() => onChange(times.includes(t) ? times.filter(v => v !== t) : [...times, t].sort())}>{t}</button>)}</div>
    <div className="group space"><input aria-label="自定义发车时刻" type="time" step={60} value={exact} onChange={e => setExact(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
      <button type="button" className="small" disabled={!exact} onClick={add}><Plus />加入时刻</button></div>
  </section>;
}
