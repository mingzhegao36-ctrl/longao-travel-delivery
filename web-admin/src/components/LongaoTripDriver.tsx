import { useEffect, useState } from 'react';
import { StatusBanner, field, primaryButton, secondaryButton } from '@/components/BusinessUI';
import { longaoApi } from '@/lib/longao-api';

interface EnabledBoard {
  enabled: true;
  manualCount?: number;
  canManage:boolean; assignedDriver:string; assignedStations:string[]; token:string;
  drivers:{accountId:string;label:string}[]; stops:{id:string;name:string}[];
}
type Board = EnabledBoard | { enabled: false; issue: string };
export function LongaoTripDriver({tripId,csrf}:{tripId:string;csrf:string}) {
  const [board,setBoard]=useState<Board>();
  const [driver,setDriver]=useState('');
  const [stations,setStations]=useState<string[]>([]);
  const [note,setNote]=useState('班次核销授权');
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [loading,setLoading]=useState(true);
  const [revision,reload]=useState(0);
  const [key,setKey]=useState(()=>crypto.randomUUID());
  const path='admin/trip-checkin/'+encodeURIComponent(tripId);
  useEffect(()=>{
    let active=true;
    longaoApi<Board>(path).then(result=>{
      if(!active)return;
      setBoard(result);
      if (result.enabled === false) return;
      setDriver(result.assignedDriver || '');
      const firstAssignment = !result.assignedDriver && !result.assignedStations.length;
      setStations(firstAssignment ? result.stops.map(stop => stop.id) : result.assignedStations);
      setKey(crypto.randomUUID());
    }).catch(e=>{if(active){setBoard(undefined);setMessage(e.message);}})
      .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[path,revision]);
  function reloadBoard() {
    setLoading(true);
    reload(v=>v+1);
  }
  const reloadButton = <button type="button" className={secondaryButton} disabled={busy || loading}
    onClick={()=>{setMessage('');reloadBoard();}}>重新加载授权</button>;
  if (board?.enabled === false) return <><StatusBanner>{board.issue}</StatusBanner>{reloadButton}</>;
  return <form className="space-y-3" onChange={()=>{setKey(crypto.randomUUID());setMessage('');}} onSubmit={async e=>{
    e.preventDefault();
    if(!board || loading || busy)return;
    setBusy(true);
    try {
      await longaoApi(path,{token:board.token,driverAccountId:driver,stationIds:stations,reason:note.trim()},csrf,key);
      setMessage('核销权限已保存');reloadBoard();
    } catch(e){setMessage(e instanceof Error?e.message:'保存失败');}
    finally{setBusy(false);}
  }}>
    {board?.manualCount !== undefined && <p>本班待人工查验 {board.manualCount} 人</p>}
    <select aria-label="核销司机" className={field} value={driver} required onChange={e=>setDriver(e.target.value)}>
      <option value="">选择司机</option>{board?.drivers.map(d=><option key={d.accountId} value={d.accountId}>{d.label}</option>)}
    </select>
    <fieldset disabled={busy || !board?.canManage}><legend>允许核销的站点</legend>
      <div className="my-2 flex gap-2">{['全选', '清空'].map(action => <button type="button" key={action} className={secondaryButton} onClick={() => {
        setStations(action === '全选' ? (board?.stops || []).map(stop => stop.id) : []);
        setKey(crypto.randomUUID());
        setMessage('');
      }}>{action}</button>)}</div>{board?.stops.map(s=><label key={s.id} className="mr-4">
      <input type="checkbox" value={s.id} checked={stations.includes(s.id)} onChange={e=>setStations(old=>e.target.checked?[...old,s.id]:old.filter(id=>id!==s.id))}/>{s.name}</label>)}</fieldset>
    <input aria-label="授权原因" className={field} placeholder="授权原因" required value={note} onChange={e=>setNote(e.target.value)}/>
    <button className={primaryButton} disabled={!board?.canManage||busy||loading||!driver||!stations.length||!note.trim()}>保存核销权限</button>
    {reloadButton}
    {message && <p role="status">{message}</p>}
  </form>;
}
