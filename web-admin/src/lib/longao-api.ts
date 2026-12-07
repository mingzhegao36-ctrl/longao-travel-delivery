export async function longaoApi<T>(path:string,body?:unknown,csrf='',key=''):Promise<T> {
  const res=await fetch('/longao-api/'+path,{
    method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',
    headers:{'Content-Type':'application/json','X-CSRF-Token':csrf,...(key?{'Idempotency-Key':key}:{})},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  if(!res.ok) throw new Error((await res.json().catch(()=>({}))).message || '请核对龙奥登录状态和操作权限');
  return res.json();
}
