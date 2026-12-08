import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { Station } from '@/lib/longao/types';

export default function StationLibrary({ stations, busy, edit, remove, add }: {
  stations: Station[]; busy: boolean; edit(s: Station): void; remove(s: Station): void;
  add(name: string, city: string): Promise<boolean>;
}) {
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  return <><form className="station-add" onSubmit={async e => {
    e.preventDefault();
    if (await add(name.trim(), city.trim())) { setName(''); setCity(''); }
  }}>
    <label>站名<input autoComplete="off" required maxLength={40} value={name} onChange={e => setName(e.target.value)} placeholder="输入站点名称" /></label>
    <label>城市<input required maxLength={40} value={city} onChange={e => setCity(e.target.value)} placeholder="所在城市" /></label>
    <button className="primary" disabled={busy}><Plus />新增</button>
  </form><div className="catalog-list">{stations.map(s => <div key={s.id} className="catalog-row"><span><b>{s.name}</b><small>{s.city}</small></span>
    <div className="group"><button className="iconbtn" aria-label={'编辑 ' + s.name} disabled={busy} onClick={() => edit(s)}><Pencil /></button>
      <button className="iconbtn" aria-label={'删除 ' + s.name} disabled={busy} onClick={() => remove(s)}><Trash2 /></button></div>
    </div>)}{!stations.length && <p className="empty">暂无站点</p>}</div></>;
}
