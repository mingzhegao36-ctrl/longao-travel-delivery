import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sale,validateSchedule,validateFares} from '../apps/api/dist/sale-policy.js';
import {CatalogService} from '../apps/api/dist/catalog.service.js';
const ids=['a','b','c'];
const times=(date='2026-11-10')=>ids.map((stationId,i)=>({stationId,arrivalAt:`${date}T${10+i}:00:00+08:00`,departureAt:`${date}T${10+i}:00:00+08:00`}));
const fares=[{fromId:'a',toId:'b',fareFen:10000},{fromId:'b',toId:'c',fareFen:4500},{fromId:'a',toId:'c',fareFen:12000}];
const at=s=>Date.parse(s+'+08:00');
test('independent intervals, per-stop cutoff before/at boundary, departed origin',()=>{
 assert.equal(sale(ids,times(),fares,'a','c',at('2026-11-10T09:29:59')).fareFen,12000);
 assert.equal(sale(ids,times(),fares,'a','c',at('2026-11-10T09:30:00')),null);
 assert.equal(sale(ids,times(),fares,'b','c',at('2026-11-10T10:29:59')).fareFen,4500);
 assert.equal(sale(ids,times(),fares,'b','c',at('2026-11-10T10:30:00')),null);
 assert.equal(sale(ids,times(),fares,'c','a',at('2026-11-10T08:00:00')),null);
 assert.equal(sale(ids,undefined,fares,'a','c',at('2026-11-10T08:00:00')),null);
});
test('21 calendar days, Beijing midnight rollover and cross-day boarding',()=>{
 const now=at('2026-11-10T00:00:00');
 assert.ok(sale(ids,times('2026-11-30'),fares,'a','c',now));
 assert.equal(sale(ids,times('2026-12-01'),fares,'a','c',now),null);
 assert.ok(sale(ids,times('2026-12-01'),fares,'a','c',now+86400000));
 assert.equal(sale(ids,times('2026-11-09'),fares,'a','c',now),null);
 const t=times();t[0]={stationId:'a',arrivalAt:'2026-11-09T23:00:00+08:00',departureAt:'2026-11-09T23:00:00+08:00'};
 assert.ok(sale(ids,t,fares,'b','c',now));
});
test('invalid time order, date, station coverage, price and duplicate rejection',()=>{
 for(const t of [[],times().reverse(),times().map(s=>({...s,arrivalAt:'2026-02-30T10:00:00+08:00'})),times().map(s=>({...s,departureAt:'2026-11-10T09:00:00+08:00'}))])assert.throws(()=>validateSchedule(ids,t));
 for(const f of [[...fares,fares[0]],[{...fares[0],fareFen:1.1}],[{...fares[0],fareFen:-1}],[{...fares[0],fromId:'x'}]])assert.throws(()=>validateFares(ids,f));
});
test('persistent service queries and selection share policy, versions and cross-date fares',()=>{
 const dir=mkdtempSync(join(tmpdir(),'longao-sale-')); const old={...process.env};const clock=Date.now;
 Object.assign(process.env,{NODE_ENV:'development',HOST:'127.0.0.1',DEMO_AUTH_ENABLED:'true',CATALOG_SEED:'false',CATALOG_DB_PATH:join(dir,'db.sqlite')});
 Date.now=()=>at('2026-11-10T08:00:00');let c=new CatalogService();
 try{
 const stations=ids.map(name=>c.save('stations',undefined,{name,address:'虚构',enabled:true},'admin'));
 const si=stations.map(s=>s.id), prices=fares.map(f=>({...f,fromId:si[ids.indexOf(f.fromId)],toId:si[ids.indexOf(f.toId)]}));
 let r=c.save('routes',undefined,{name:'测试',stationIds:si,intervalFares:prices,enabled:true},'admin');
 const make=date=>c.save('trips',undefined,{routeId:r.id,stopTimes:times(date).map((s,i)=>({...s,stationId:si[i]})),capacity:30,fareFen:99999,enabled:true},'admin');
 const t=make('2026-11-10');make('2026-11-30');make('2026-12-01');
 assert.equal(c.query(r.id,'2026-11-30',si[0],si[2]).trips[0].fareFen,12000);
 assert.throws(()=>c.query(r.id,'2026-12-01',si[0],si[2]));
 const previous=c.orderSelection(t.id,si[0],si[2]);
 r=c.save('routes',r.id,{...r,intervalFares:prices.map(f=>({...f,fareFen:15000}))},'admin');
 assert.notEqual(c.orderSelection(t.id,si[0],si[2]).selectionVersion,previous.selectionVersion);
 assert.equal(previous.referenceFareFen,12000);
 Date.now=()=>at('2026-11-10T10:00:00');
 assert.equal(c.query(r.id,'2026-11-10',si[0],si[2]).trips.length,0);
 assert.equal(c.query(r.id,'2026-11-10',si[1],si[2]).trips.length,1);
 assert.throws(()=>c.orderSelection(t.id,si[0],si[2]));
 assert.equal(c.orderSelection(t.id,si[1],si[2]).referenceFareFen,prices.find(f => f.fromId === si[1] && f.toId === si[2]).fareFen);
 c.onModuleDestroy();c=new CatalogService();assert.equal(c.query(r.id,'2026-11-10',si[1],si[2]).trips.length,1);
 }finally{c.onModuleDestroy();Date.now=clock;for(const k of Object.keys(process.env))if(!(k in old))delete process.env[k];Object.assign(process.env,old);rmSync(dir,{recursive:true,force:true});}
});
