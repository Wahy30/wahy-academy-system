import { validCurrency, type Allocation } from './client';
// Both contract currencies use two minor-unit digits. Never multiply a floating decimal by 100.
export function parseMinor(input:string):number|null {
  const s=input.trim().replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-0x660)).replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-0x6f0)).replace('٫','.');
  if(!/^\d{1,16}(?:\.\d{1,2})?$/.test(s))return null;
  const [whole='',fraction='']=s.split('.'),n=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
  return n>0n&&n<=BigInt(Number.MAX_SAFE_INTEGER)?Number(n):null;
}
export function moneyText(amount:unknown,currency:unknown):string {
  if(typeof amount!=='number'||!Number.isSafeInteger(amount)||!validCurrency(currency))return 'مش متاح';
  const n=BigInt(amount),abs=n<0n?-n:n,whole=new Intl.NumberFormat('en-US',{maximumFractionDigits:0}).format(abs/100n),fraction=new Intl.NumberFormat('en-US',{minimumIntegerDigits:2,useGrouping:false}).format(abs%100n);
  return (n<0n?'−':'')+whole+'.'+fraction+' '+currency;
}
export function splitMatches(total:number,allocations:readonly Allocation[]):boolean {
  let left=total;const seen=new Set<string>();
  if(!Number.isSafeInteger(total)||total<=0||!allocations.length||allocations.length>50)return false;
  for(const a of allocations){if(!Number.isSafeInteger(a.amount)||a.amount<=0||a.amount>left||seen.has(a.invoice_id))return false;seen.add(a.invoice_id);left-=a.amount;}return left===0;
}
