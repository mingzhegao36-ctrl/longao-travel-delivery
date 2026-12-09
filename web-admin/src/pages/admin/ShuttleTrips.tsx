import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import type { Catalog, Trip } from '@/lib/longao/types';
import { localTime } from '@/lib/longao/catalog-form';
import { routeLabel } from './bus-directory-labels';
import { useLongaoAuth } from '@/hooks/longao-auth-context';
import { ShuttleDialog } from './ShuttleDialog';
import { tripSaleState, shiftedStops } from './trip-operation';

export function TripList({ catalog, trips, wholeMonth, routeFilter, setRoute, stationName, manage }: {
  catalog: Catalog; trips: Trip[]; wholeMonth: boolean; routeFilter: string; setRoute(id: string): void;
  stationName(id: string): string; manage(t: Trip): void;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const now = Date.now();
  const routes = new Map(catalog.routes.map(r => [r.id, r]));
  const name = (t: Trip) => t.routePlan?.name || routes.get(t.routeId)?.name || catalog.archivedRouteNames?.[t.routeId] || '历史线路';
  const rows = trips.filter(t => {
    const state = tripSaleState(t, routes.get(t.routeId), catalog.saleSettings?.cutoffMinutes, now);
    return (!routeFilter || routeFilter === t.routeId) && (!filter || state === filter) &&
      [name(t), ...t.stopTimes.map(s => stationName(s.stationId))].some(n => n.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  }).sort((a,b) => Date.parse(a.departureAt) - Date.parse(b.departureAt) || name(a).localeCompare(name(b)));
  return <section className="panel space"><header className="panelhead"><h2>班次列表</h2><span className="daycount">{rows.length} 班</span></header>
    <div className="group padded"><label className="search"><Search className="ico" /><input placeholder="搜索线路、站点" value={search} onChange={e => setSearch(e.target.value)} /></label>
      <select aria-label="筛选线路" value={routeFilter} onChange={e => setRoute(e.target.value)}><option value="">全部线路</option>
        {catalog.routes.map(r => <option key={r.id} value={r.id}>{routeLabel(r, catalog)}</option>)}</select>
      <select aria-label="筛选班次状态" value={filter} onChange={e => setFilter(e.target.value)}><option value="">全部状态</option>
        {['可售','已售罄','已停售','已截售','线路下架','已取消'].map(s => <option key={s}>{s}</option>)}</select></div>
    <div className="tablewrap"><table><thead><tr>{['始发时刻','线路 / 起讫站','已占 / 总座位','售票状态','车务安排','操作'].map(h => <th key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map(t => {
      const datetime = localTime(t.departureAt);
      const seats = t.segments?.[0];
      const state = tripSaleState(t, routes.get(t.routeId), catalog.saleSettings?.cutoffMinutes, now);
      return <tr key={t.id}><td><strong>{datetime.slice(11)}</strong><small>{datetime.slice(0,10)}</small></td>
        <td><b>{name(t)}</b><small>{stationName(t.stopTimes[0]?.stationId)} → {stationName(t.stopTimes.at(-1)?.stationId ?? '')}</small></td>
        <td><b>{seats?.occupied ?? '—'}</b> / {t.capacity}<small>{seats && <><span className="capacity"><i style={{ width: (100 * seats.occupied / t.capacity) + '%' }} /></span>余 {seats.remaining}</>}</small></td>
        <td><span className={'pill ' + (state === '可售' ? 'live' : state === '已售罄' ? 'draft' : '')}>{state}</span></td>
        <td>{t.driverLabel || '待调度'}<small>{t.vehiclePlate || '车辆待分配'}</small></td><td><button className="small" onClick={() => manage(t)}>管理</button></td></tr>;
    })}</tbody></table></div>{!rows.length && <div className="empty">{wholeMonth ? '本月无匹配班次' : '当天无匹配班次'}</div>}</section>;
}

type Dispatch = { token: string; driver: string };
type Board = { enabled: boolean; manualCount?: number; canManage?: boolean; token?: string; assignedDriver?: string; issue?: string;
  drivers?: { accountId: string; label: string }[] };
type Vehicle = { plate: string; seats: number; enabled: boolean };

export function TripManager({ trip, catalog, busy, pendingControls, message, submit, close, impact, grant, remove }: {
  trip: Trip; catalog: Catalog; busy: boolean; pendingControls?: React.ReactNode; message?: string;
  submit(item: Record<string,unknown>, reason: string, dispatch?: Dispatch): Promise<void>;
  close(): void; impact(): void; grant(): void; remove(): void;
}) {
  const { api } = useLongaoAuth();
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [board, setBoard] = useState<Board>();
  const [driver, setDriver] = useState('');
  const [time, setTime] = useState(localTime(trip.departureAt).slice(11));
  const [capacity, setCapacity] = useState(String(trip.capacity));
  const [plate, setPlate] = useState(trip.vehiclePlate || '');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [fleetError, setFleetError] = useState('');
  useEffect(() => {
    let active = true;
    api.request<{ items: Vehicle[] }>('/admin/fleet').then(v => { if (active) setVehicles(v.items.filter(x => x.enabled)); })
      .catch(e => { if (active) setFleetError(e.message); });
    if (!trip.cancelledAt && !trip.suspension && trip.enabled) {
      api.request<Board>('/admin/trip-checkin/' + encodeURIComponent(trip.id)).then(b => {
        if (active) { setBoard(b); setDriver(b.assignedDriver || ''); }
      }).catch(e => { if (active) setBoard({ enabled: false, issue: e.message }); });
    }
    return () => { active = false; };
  }, [api, trip.id, trip.version, trip.enabled, trip.suspension, trip.cancelledAt]);
  const route = catalog.routes.find(r => r.id === trip.routeId);
  const state = tripSaleState(trip, route, catalog.saleSettings?.cutoffMinutes);
  const closed = state === '已取消' || state === '已截售';
  const occupied = trip.segments?.[0]?.occupied;
  const sold = trip.hasOrders || (occupied ?? 0) > 0;
  const paused = !trip.enabled || !!trip.salesPaused;
  const locked = busy || !!pendingControls;
  async function save(action: string) {
    setError('');
    try {
      let data: Record<string,unknown> = { version: trip.version, routeId: trip.routeId, stopTimes: trip.stopTimes, vehiclePlate: trip.vehiclePlate || '',
        fareFen: trip.fareFen, capacity: trip.capacity, enabled: trip.enabled, salesPaused: !!trip.salesPaused, manageTrip: true };
      let dispatch: Dispatch | undefined;
      if (action === '保存调整') {
        const n = Number(capacity);
        if (!Number.isInteger(n) || n < Math.max(1, occupied ?? 0) || n > 200) throw Error('总座位须为 1 至 200 的整数，且不能低于已售与锁座合计。');
        const vehicle = vehicles.find(v => v.plate === plate);
        if (vehicle && n > vehicle.seats) throw Error('总座位超过所选车辆的核载。');
        const changedDriver = driver !== (board?.assignedDriver || '');
        const changedVehicle = plate !== (trip.vehiclePlate || '');
        const reschedule = time !== localTime(trip.departureAt).slice(11);
        if (changedVehicle || changedDriver || (driver && (reschedule || n !== trip.capacity))) {
          if (!board?.enabled || !board.canManage || !board.token) throw Error('当前账号或环境无法调整车务安排。');
          if (!!driver !== !!plate) throw Error('请选择车辆及司机，或将两项都设为待调度。');
          dispatch = { driver, token: board.token };
        }
        data = { ...data, capacity: n, vehiclePlate: plate, stopTimes: shiftedStops(trip, time) };
      } else if (action === '取消班次') {
        data = { ...data, cancelEmpty: true, enabled: false, salesPaused: true };
      } else {
        data = { ...data, enabled: true, salesPaused: action === '停售' };
      }
      await submit(data, action, dispatch);
    } catch (e) { setError(e instanceof Error ? e.message : '保存失败'); }
    setConfirm('');
  }
  const controls = <>{pendingControls || <>
    <button className="small danger" disabled={locked || sold || !!trip.suspension} onClick={remove}>删除班次</button>
    <button className="small danger" disabled={closed || occupied === undefined || occupied > 0 || locked} onClick={() => setConfirm('取消班次')}>取消班次</button>
    <button className="small" disabled={closed || locked || (paused && state === '线路下架')} onClick={() => setConfirm(paused ? '恢复开售' : '停售')}>{paused ? '恢复开售' : '停售'}</button>
    <button className="primary" disabled={closed || locked} onClick={() => void save('保存调整')}>保存调整</button></>}</>;
  return <ShuttleDialog title="班次管理" close={close} footer={controls}>
    <div className="between"><h3>{trip.routePlan?.name || route?.name}</h3><span className={'pill ' + (state === '可售' ? 'live' : '')}>{state}</span></div>
    <small>{localTime(trip.departureAt).slice(0,10)} 已占 {occupied ?? '—'} / {trip.capacity} 座</small><hr className="sep" />
    <fieldset disabled={closed || locked}><label className="minirow"><b>始发时刻</b><input type="time" value={time} disabled={sold} onChange={e => setTime(e.target.value)} /></label>
      <label className="minirow"><b>总座位</b><input type="number" value={capacity} min={Math.max(1, occupied ?? 0)} max={200} onChange={e => setCapacity(e.target.value)} /></label>
      <label className="minirow"><b>执行车辆</b><select disabled={!board?.canManage || !!fleetError} value={plate} onChange={e => setPlate(e.target.value)}>
        <option value="">待调度</option>{plate && !vehicles.some(v => v.plate === plate) && <option>{plate}</option>}
        {vehicles.map(v => <option key={v.plate} value={v.plate}>{v.plate} · {v.seats} 座</option>)}</select></label>
      {board?.manualCount !== undefined && <p>本班待人工查验 {board.manualCount} 人</p>}
      <label className="minirow"><b>司机</b><select disabled={!board?.canManage} value={driver} onChange={e => setDriver(e.target.value)}>
        <option value="">待调度</option>{driver && !board?.drivers?.some(d => d.accountId === driver) && <option value={driver}>原安排司机</option>}
        {board?.drivers?.map(d => <option key={d.accountId} value={d.accountId}>{d.label}</option>)}</select></label></fieldset>
    {sold && <p className="note warn">已有订单或占座，发车时刻已锁定，班次须保留。</p>}
    {trip.suspension && <p className="note warn">该班次已有正式停运记录，需保留该班次。</p>}
    {(fleetError || board?.enabled === false) && <p className="note warn">{fleetError || board?.issue}</p>}
    <details className="plan-options"><summary>履约与停运</summary><div className="group space">
      <button className="small" onClick={grant}>指定核销站点</button><button className="small" onClick={impact}>影响与停运</button></div></details>
    {(error || message) && <p role="alert" className="note err">{error || message}</p>}
    {confirm && <ShuttleDialog title={confirm} close={() => setConfirm('')} footer={<>
      <button onClick={() => setConfirm('')}>返回</button><button className="primary" disabled={locked} onClick={() => void save(confirm)}>确认{confirm}</button></>}>
      <p>{confirm === '取消班次' ? '取消后保留历史记录，乘客将无法购买该班次。' : confirm === '停售' ? '停售后原有订单继续有效。' : '该班次将恢复乘客购票。'}</p></ShuttleDialog>}
  </ShuttleDialog>;
}
