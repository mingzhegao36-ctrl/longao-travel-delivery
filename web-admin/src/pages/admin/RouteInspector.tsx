import { useState, type ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';
import type { Route, Trip } from '@/lib/longao/types';
import { localTime } from '@/lib/longao/catalog-form';
import { RouteDiagram } from './RouteMap';
import { localDay } from './bus-directory-labels';

export default function RouteInspector({ route, trips, stationName, city, children }: {
  route: Route; trips: Trip[]; stationName(id: string): string; city(id: string): string; children: ReactNode;
}) {
  const [tab, setTab] = useState('stops');
  const ids = route.stationIds;
  const pairs = ids.flatMap((fromId, i) => ids.slice(i + 1).map(toId => ({ fromId, toId,
    fare: route.intervalFares?.find(f => f.fromId === fromId && f.toId === toId)?.fareFen })));
  const full = pairs.find(f => f.fromId === ids[0] && f.toId === ids.at(-1))?.fare;
  const today = trips.filter(t => t.routeId === route.id && !t.suspension && !t.cancelledAt && localTime(t.departureAt).startsWith(localDay()));
  return <section className="panel">
    <RouteDiagram ids={ids} name={route.name} stationName={stationName} city={city} minutes={route.travelMinutes?.at(-1)} />
    <div className="metrics two"><div><small>全程票价</small><b>{full ? '¥' + full / 100 : '待定价'}</b></div>
      <div><small>今日班次</small><b>{today.length} 班</b></div></div>
    <div className="tabs">{[['stops', '沿途站点'], ['fares', '区间票价 · ' + pairs.length]].map(([key, label]) =>
      <button key={key} className={key === tab ? 'on' : ''} aria-pressed={key === tab} onClick={() => setTab(key)}>{label}</button>)}</div>
    <div className="padded">{tab === 'stops' ? ids.map((id, i) => <div className="stationrow" key={id}><i className="dot" />
      <b>{stationName(id)}<span className="index">{!i ? '始发' : i === ids.length - 1 ? '终到' : '途经'}</span></b>
      <small>{!i ? '0' : '+' + (route.travelMinutes?.[i] || '—')} 分钟</small></div>) :
      pairs.map(f => <div className="fareline" key={f.fromId + '/' + f.toId}><span className="pair">
        {stationName(f.fromId)}<ArrowRight className="ico" />{stationName(f.toId)}</span><b>{f.fare ? '¥' + f.fare / 100 : '待定价'}</b></div>)}
      {route.draft && route.enabled && <p className="note space">有未发布的修改</p>}</div>
    <div className="actions">{children}</div>
  </section>;
}
