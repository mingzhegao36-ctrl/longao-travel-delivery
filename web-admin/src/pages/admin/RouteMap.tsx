import { Clock3, MapPin } from 'lucide-react';

export function RouteDiagram({ ids, name, stationName, city, minutes }: {
  ids: string[]; name: string; stationName(id: string): string; city(id: string): string; minutes?: number;
}) {
  const columns = ids.length < 5 ? Math.max(1, ids.length) : ids.length <= 6 ? 3 : 4;
  const slot = 480 / columns;
  const stops = ids.map(id => {
    const chars = Array.from(stationName(id));
    return { id, lines: Array.from({ length: Math.ceil(chars.length / 7) }, (_, i) => chars.slice(i * 7, i * 7 + 7).join('')) };
  });
  let y = 23;
  const points = stops.map((stop, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const x = ((row % 2 ? columns - 1 - col : col) + 0.5) * slot;
    const point = { ...stop, x, y };
    if (col === columns - 1 || i === stops.length - 1) {
      y += Math.max(...stops.slice(i - col, i + 1).map(s => s.lines.length)) * 16 + 54;
    }
    return point;
  });
  const path = points.map(({ x, y }, i) => {
    if (!i) return 'M ' + x + ' ' + y;
    if (points[i - 1].y === y) return 'L ' + x + ' ' + y;
    const bend = x + (x > 240 ? 1 : -1) * (slot / 2 - 6);
    return 'C ' + bend + ' ' + points[i - 1].y + ' ' + bend + ' ' + y + ' ' + x + ' ' + y;
  }).join(' ');
  const origin = ids[0];
  const end = ids.at(-1);
  return <div className="map bus-map">
    <div className="maphead"><div><h2>{name || '新建线路'}</h2><small>{origin && end
      ? (city(origin) || stationName(origin)) + ' 出发 · ' + (city(end) || stationName(end)) + ' 抵达'
      : '从站点库选择首站'}</small></div></div>
    {!!points.length && <svg className="diagram all-stops" viewBox={'0 0 480 ' + (y - 19)} role="img"
      aria-label={ids.map(stationName).join(' → ')}><path d={path} fill="none" stroke="#ffc66e" strokeWidth="3" />
      {points.map(({ id, x, y, lines }, i) => <g key={id} className="map-stop">
        <circle cx={x} cy={y} r="10" fill={i === points.length - 1 ? '#ffce7c' : '#e1f2ff'} stroke="#244967" strokeWidth="2" />
        <text x={x} y={y + 3.8} fontSize="10" fontWeight="700" textAnchor="middle" fill="#143957">{i + 1}</text>
        <text className="map-label" textAnchor="middle" fontSize="14" fontWeight="600" fill="white">{lines.map((line, k) =>
          <tspan key={k} x={x} y={y + 27 + k * 16}>{line}</tspan>)}</text>
      </g>)}</svg>}
    <div className="mapfoot"><span className="inline"><MapPin className="ico" />{ids.length} 个站点</span>
      <span className="inline"><Clock3 className="ico" />{minutes ?? '—'} 分钟</span></div>
  </div>;
}
