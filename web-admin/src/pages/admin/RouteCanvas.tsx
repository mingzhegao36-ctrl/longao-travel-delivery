import { useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, ChevronUp, GripVertical, Pencil, Plus, Search, X } from 'lucide-react';
import type { CatalogForm } from '@/lib/longao/catalog-form';
import type { Catalog } from '@/lib/longao/types';
import { RouteDiagram } from './RouteMap';
import './bus-operations.css';

export default function RouteCanvas({ catalog, form, change, reorder, manage }: {
  catalog: Catalog; form: CatalogForm; change(patch: Partial<CatalogForm>): void;
  reorder(ids: string[]): void; manage(): void;
}) {
  const [search, setSearch] = useState('');
  const [over, setOver] = useState('');
  const dragging = useRef('');
  const names = (id: string) => catalog.stations.find(s => s.id === id)?.name ?? '历史站点';
  const ids = form.stationIds;
  const matches = catalog.stations.filter(s => !s.deleted && s.enabled &&
    (s.name + (s.city ?? '')).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const cities = [...new Set(matches.map(s => s.city || '其他站点'))];
  function move(id: string, target: number) {
    if (!ids.includes(id) || target < 0 || target >= ids.length || ids[target] === id) return;
    const next = ids.filter(value => value !== id);
    next.splice(target, 0, id);
    reorder(next);
  }
  return <div className="editgrid bus-editor">
    <section className="panel"><header className="panelhead"><h2>站点库</h2><button className="small" onClick={manage}>管理</button></header>
      <div className="library"><label className="search"><Search className="ico" /><input placeholder="搜索站名或城市" aria-label="搜索站名或城市"
        value={search} onChange={e => setSearch(e.target.value)} /></label><div className="libscroll">
        {cities.map(city => <div key={city}><div className="libgroup">{city}</div>
          {matches.filter(s => (s.city || '其他站点') === city).map(s =>
            <button className="libitem" key={s.id} disabled={ids.includes(s.id)} onClick={() => reorder([...ids, s.id])}>
              {ids.includes(s.id) ? <Check className="ico" /> : <Plus className="ico" />}{s.name}</button>)}</div>)}
        {!cities.length && <p className="empty">未找到站点</p>}</div></div></section>
    <section className="panel"><RouteDiagram ids={ids} name={form.name} stationName={names}
      city={id => catalog.stations.find(s => s.id === id)?.city || ''} minutes={form.travelMinutes[ids[ids.length - 1]]} />
      <div className="padded"><label className="subline" htmlFor="shuttle-name">线路名称</label>
        <input id="shuttle-name" className="editname" maxLength={60} placeholder="选站后自动命名，可直接修改" value={form.name} onChange={e => change({ name: e.target.value })} />
        <hr className="sep" /><h3>行驶站序</h3>
        {ids.map((id, i) => <div key={id} className={'edstop' + (over === id ? ' over' : '')}
          onDragOver={e => { if (dragging.current) { e.preventDefault(); setOver(id); } }}
          onDrop={e => { e.preventDefault(); move(dragging.current, i); dragging.current = ''; setOver(''); }}>
          <span className="num grip" draggable title="拖动调整站序" onDragStart={e => {
            dragging.current = id; e.dataTransfer.setData('text/plain', id); e.dataTransfer.effectAllowed = 'move';
          }} onDragEnd={() => { dragging.current = ''; setOver(''); }}><GripVertical className="ico" />{String(i + 1).padStart(2, '0')}</span>
          <div><div className="between"><b>{names(id)}</b><div className="group">
            <button className="iconbtn" aria-label={'上移 ' + names(id)} disabled={!i} onClick={() => move(id, i - 1)}><ChevronUp /></button>
            <button className="iconbtn" aria-label={'下移 ' + names(id)} disabled={i === ids.length - 1} onClick={() => move(id, i + 1)}><ChevronDown /></button>
            <button className="iconbtn" aria-label={'移除 ' + names(id)} onClick={() => reorder(ids.filter(v => v !== id))}><X /></button></div></div>
          <div className="tools"><small>{i ? '距始发' : '始发'}</small>{i ? <input aria-label={names(id) + '累计分钟'} type="number" min={1} max={1440}
            value={form.travelMinutes[id] || ''} placeholder="分钟" onChange={e => change({ travelMinutes: { ...form.travelMinutes, [id]: Number(e.target.value) } })} /> : '0'}<small>分钟</small></div>
          </div></div>)}
        {!ids.length && <p className="empty">点选左侧站点，第一站将作为始发站。</p>}
      </div></section>
    <section className="panel"><header className="panelhead"><h2>区间定价</h2>
      <span className="daycount">{form.fares.filter(f => Number(f.yuan) > 0).length} / {form.fares.length}</span></header>
      <div className="padded">{form.fares.map((fare, i) => <label key={fare.fromId + '/' + fare.toId} className="fareline editable">
        <span className="pair">{names(fare.fromId)}<ArrowRight className="ico" />{names(fare.toId)}</span>
        <span className="priceedit">¥<input className="fare" aria-label={names(fare.fromId) + '至' + names(fare.toId) + '票价'}
          inputMode="decimal" placeholder="点此定价" value={fare.yuan} onChange={e => change({ fares: form.fares.map((f, j) => i === j ? { ...f, yuan: e.target.value } : f) })} /><Pencil className="ico" /></span>
      </label>)}{!form.fares.length && <p className="empty">选满两个站点后生成可售区间。</p>}</div></section>
  </div>;
}
