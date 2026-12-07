import { useEffect, useState } from 'react';
import { longaoApi } from '@/lib/longao-api';

interface Board {
  canManage:boolean; assignedDriver:string; assignedStations:string[]; token:string;
  drivers:{accountId:string;label:string}[]; stops:{id:string;name:string}[];
}
export function LongaoTripDriver({tripId,csrf}:{tripId:string;csrf:string}) {
  const [board,setBoard]=useState<Board>();
  const [driver,setDriver]=useState('');
  const [stations,setStations]=useState<string[]>([]);
  const [note,setNote]=useState('');
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [revision,reload]=useState(0);
  const [key,setKey]=useState(()=>crypto.randomUUID());
  const path='admin/trip-checkin/'+encodeURIComponent(tripId);
  useEffect(()=>{
    let active=true;
    longaoApi<Board>(path).then(result=>{
      if(!active)return;
      setBoard(result);setDriver(result.assignedDriver||'');setStations(result.assignedStations);setKey(crypto.randomUUID());
    }).catch(e=>{if(active)setMessage(e.message);});
    return ()=>{active=false;};
  },[path,revision]);
  return <form className="space-y-3" onChange={()=>{setKey(crypto.randomUUID());setMessage('');}} onSubmit={async e=>{
    e.preventDefault();
    if(!board || busy)return;
    setBusy(true);
    try {
      await longaoApi(path,{token:board.token,driverAccountId:driver,stationIds:stations,reason:note.trim()},csrf,key);
      setMessage('核销权限已保存');reload(v=>v+1);
    } catch(e){setMessage(e instanceof Error?e.message:'保存失败');}
    finally{setBusy(false);}
  }}>
    <select aria-label="核销司机" className="rounded border bg-background p-2" value={driver} required onChange={e=>setDriver(e.target.value)}>
      <option value="">选择司机</option>{board?.drivers.map(d=><option key={d.accountId} value={d.accountId}>{d.label}</option>)}
    </select>
    <fieldset><legend>允许核销的站点</legend>{board?.stops.map(s=><label key={s.id} className="mr-4">
      <input type="checkbox" value={s.id} checked={stations.includes(s.id)} onChange={e=>setStations(old=>e.target.checked?[...old,s.id]:old.filter(id=>id!==s.id))}/>{s.name}</label>)}</fieldset>
    <input aria-label="授权原因" className="rounded border bg-background p-2" placeholder="授权原因" required value={note} onChange={e=>setNote(e.target.value)}/>
    <button className="ml-2 text-primary disabled:opacity-50" disabled={!board?.canManage||busy||!driver||!stations.length||!note.trim()}>保存核销权限</button>
    {message && <p role="status">{message}</p>}
  </form>;
}
