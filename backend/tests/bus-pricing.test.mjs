import assert from 'node:assert/strict';
import {test} from 'node:test';
import {pricePassengers, passengerFare} from '../apps/api/dist/bus-pricing.js';
const p=(id,birthDate)=>({id,version:1,name:id,birthDate});
const adult=p('adult','1990-01-01');
test('full fare from third birthday and eighteen-year adult eligibility use ride date',()=>{
 const child=p('child','2023-11-20'), teen=p('teen','2008-11-20');
 assert.equal(passengerFare(child.birthDate,'2026-11-20',10000,'ZTC06-20261110-v1').unitFareFen,5000);
 for(const date of ['2026-11-19'])assert.equal(pricePassengers([adult,child],date,10000).tickets[1].unitFareFen,5000);
 assert.equal(pricePassengers([adult,child],'2026-11-20',10000).tickets[1].unitFareFen,10000);
 assert.throws(()=>pricePassengers([teen,child],'2026-11-19',10000));
 assert.equal(pricePassengers([teen,child],'2026-11-20',10000).adultCompanionCount,1);
});
test('leap-day birthdays use Feb 28 in non-leap years, Feb 29 in leap years',()=>{
 const c=p('child','2024-02-29'), a=p('adult','2008-02-29');
 assert.equal(pricePassengers([adult,c],'2027-02-27',4501).tickets[1].unitFareFen,2251);
 assert.equal(pricePassengers([adult,c],'2027-03-01',4501).tickets[1].unitFareFen,4501);
 assert.equal(pricePassengers([a],'2026-02-27',100).adultCompanionCount,0);
 assert.equal(pricePassengers([a],'2026-02-28',100).adultCompanionCount,1);
 assert.equal(pricePassengers([p('leap','2021-02-28')],'2024-02-29',100).tickets[0].ticketType,'ADULT');
});
test('up to five passengers with an eligible adult, integer rounding, zero fare and invalid dates',()=>{
 const kids=[1,2,3,4].map(i=>p('c'+i,'2025-01-01'));
 const q=pricePassengers([adult,...kids.slice(0,2)],'2026-11-10',4501);
 assert.equal(q.totalFen,9003);assert.equal(q.seatCount,3);
 assert.deepEqual(q.tickets.slice(1).map(t=>t.companionId),['adult','adult']);
 assert.equal(pricePassengers([adult,...kids],'2026-11-10',4501).seatCount,5);
 assert.throws(()=>pricePassengers([adult,p('a2','1992-01-01'),...kids],'2026-11-10',4501));
 assert.throws(()=>pricePassengers(kids,'2026-11-10',4501));
 const multi=pricePassengers([adult,p('a2','1992-01-01'),...kids.slice(0,2)],'2026-11-10',4500);
 assert.equal(multi.totalFen,13500);assert.equal(multi.tickets.at(-1).companionId,'a2');
 assert.equal(pricePassengers([adult,kids[0]],'2026-11-10',0).totalFen,0);
 for(const d of ['2026-02-30','2027-01-01',''])assert.throws(()=>pricePassengers([p('bad',d)],'2026-11-10',100));
});
