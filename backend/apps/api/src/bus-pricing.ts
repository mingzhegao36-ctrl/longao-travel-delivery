import { BadRequestException } from '@nestjs/common';
import type { Traveller } from './travellers.service.js';
function anniversary(date: string, years: number) {
  const y=Number(date.slice(0,4))+years;
  const leap=y%4===0 && (y%100!==0 || y%400===0);
  return String(y).padStart(4,'0')+(date.slice(4)==='-02-29'&&!leap?'-02-28':date.slice(4));
}
function validDate(s: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
}
export function passengerFare(birthDate:string,rideDate:string,adultFareFen:number, ruleVersion?: string) {
  if(!validDate(rideDate)||!validDate(birthDate)||birthDate>rideDate||!Number.isSafeInteger(adultFareFen)||adultFareFen<0||adultFareFen>10000000)throw new BadRequestException('乘客出生日期或原票价无效');
  const birthday = anniversary(birthDate, 3);
  const child = rideDate < birthday || (rideDate === birthday && ruleVersion === 'ZTC06-20261110-v1');
  return {ticketType:child?'CHILD_HALF' as const:'ADULT' as const,eligibleCompanion:rideDate>=anniversary(birthDate,18),unitFareFen:child?Math.floor((adultFareFen+1)/2):adultFareFen};
}
export function pricePassengers(passengers: Pick<Traveller,'id'|'version'|'name'|'birthDate'>[], rideDate: string, adultFareFen: number) {
  if(!validDate(rideDate)||!Number.isSafeInteger(adultFareFen)||adultFareFen<0||adultFareFen>10000000||passengers.length<1||passengers.length>5||new Set(passengers.map(p=>p.id)).size!==passengers.length)throw new BadRequestException('乘客或计价参数无效');
  const tickets=passengers.map(p=>{
    if(!validDate(p.birthDate)||p.birthDate>rideDate)throw new BadRequestException('乘客出生日期无效或晚于乘车日期');
    return {passengerId:p.id,passengerVersion:p.version,name:p.name,birthDate:p.birthDate,...passengerFare(p.birthDate,rideDate,adultFareFen),companionId:null as string|null};
  });
  const adults=tickets.filter(t=>t.eligibleCompanion), children=tickets.filter(t=>t.ticketType==='CHILD_HALF');
  if(children.length && !adults.length)throw new BadRequestException('半价儿童须有乘车日满 18 周岁的成人同单、同班次、同区间陪同');
  children.forEach((t,i)=>{t.companionId=adults[i % adults.length].passengerId;});
  return {ruleVersion:'ZTC06-20261212-v2',rideDate,adultFareFen,tickets,totalFen:tickets.reduce((n,t)=>n+t.unitFareFen,0),seatCount:tickets.length,childCount:children.length,adultCompanionCount:adults.length};
}
export type BusPricing = Omit<ReturnType<typeof pricePassengers>,'tickets'> & {grossFen?:number;discountFen?:number;discountRuleVersion?:string;tickets:(ReturnType<typeof pricePassengers>['tickets'][number]&{grossFareFen?:number;discountFen?:number})[]};
