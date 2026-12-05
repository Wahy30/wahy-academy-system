// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// reviewed by ChatGPT and Gemini only, not an independent human review
import type { Currency } from '../../contracts/types';
import { ulid } from '../../shared/ulid';
import { cairoToday } from '../../shared/time';
import type { Ctx } from './service';
import { fields,date,sourceId,ledgerAuth,ledgerReadAuth,guardActor } from './ledger-common';
import { currency,correctionKey } from './correction-common';
import { invalid,conflict } from './validation';
import { JUMP_PCT } from './fx-rate-sources';
export const FX_RATE_SCALE=1_000_000;
// t21: provenance يدوي صريح بس — ممنوع انتحال مصدر تلقائي أو حالة accepted عشان اليوم مايتقفلش على سعر ملفّق.
// تدقيق ٣٠ M2: الحدود حسب الاتجاه — USD→EGP من ٥ لـ ٥٠٠ جنيه للدولار، والعكس EGP→USD من ٠٫٠٠٢ لـ ٠٫٢ دولار للجنيه (شامل الطرفين). نفس الحدود في ترحيل 0120.
export const DIRECTION_BOUNDS:Record<string,readonly [number,number]>={'USD:EGP':[5_000_000,500_000_000],'EGP:USD':[2_000,200_000]};
/** يحوّل استعلام LAST لعمود id بس؛ بيرمي لو الشكل اتغير (مفيش استبدال صامت بلا أثر). */
export function idOnlySql(sql:string):string{const r=sql.replace(/^SELECT [a-z_,]+ FROM /,'SELECT id FROM ');if(r===sql||!r.startsWith('SELECT id FROM '))throw new Error('exchange rate LAST query shape changed');return r;}
// تدقيق ٣٢ M7: آخر صف سليم للزوج بالظبط (أي اتجاه) جوه حدود اتجاهه — صف موروث زبالة ميتقارنش عليه.
const lastSql=(from:string,to:string)=>{const b=DIRECTION_BOUNDS[from+':'+to]!;return `SELECT id,rate_scaled FROM exchange_rates WHERE from_currency='${from}' AND to_currency='${to}' AND status<>'held' AND effective_date<=?1 AND rate_scaled BETWEEN ${b[0]} AND ${b[1]} ORDER BY effective_date DESC,id DESC LIMIT 1`;};
const nextSql=(from:string,to:string)=>{const b=DIRECTION_BOUNDS[from+':'+to]!;return `SELECT id,rate_scaled FROM exchange_rates WHERE from_currency='${from}' AND to_currency='${to}' AND status<>'held' AND effective_date>?1 AND rate_scaled BETWEEN ${b[0]} AND ${b[1]} ORDER BY effective_date ASC,id DESC LIMIT 1`;};
const MANUAL_SOURCES=['manual_cbe','manual_bank','manual_other'] as const;
interface RatePair{from_currency:Currency;to_currency:Currency;effective_date:string}
interface RateFacts extends RatePair{rate_scaled:number;source:string;status:'manual';reference:string}
export interface ExchangeRate extends RateFacts{id:string;rate_scale:number;created_at:string;created_by:string}
const PAIR=['from_currency','to_currency','effective_date'] as const;
const COLS='id,from_currency,to_currency,effective_date,rate_scaled,rate_scale,source,status,reference,created_at,created_by';
function pair(v:Record<string,unknown>):RatePair{
  const from_currency=currency(v.from_currency),to_currency=currency(v.to_currency);
  if(from_currency===to_currency)return invalid('exchange currencies must differ');
  return {from_currency,to_currency,effective_date:date(v.effective_date)};
}
function facts(v:Record<string,unknown>,today:string):RateFacts{
  const p=pair(v),n=v.rate_scaled;
  if(p.effective_date>today)return invalid('exchange rate date cannot be in the future');
  const bounds=DIRECTION_BOUNDS[p.from_currency+':'+p.to_currency];
  if(typeof n!=='number'||!Number.isSafeInteger(n)||(bounds&&(n<bounds[0]||n>bounds[1])))return invalid(`scaled rate must be an integer between ${bounds?.[0]} and ${bounds?.[1]}`);
  if(typeof v.source!=='string'||!(MANUAL_SOURCES as readonly string[]).includes(v.source))return invalid('manual rate source provenance required');
  if(typeof v.reference!=='string'||v.reference.trim().length<3||v.reference.length>500)return invalid('rate reference of 3 to 500 characters required');
  return {...p,rate_scaled:n,source:v.source,status:'manual',reference:v.reference.trim()};
}
const byKey=(db:D1Database,key:string)=>db.prepare(`SELECT ${COLS} FROM exchange_rates WHERE idempotency_key_hash=?1`).bind(key).first<ExchangeRate>();
export async function createExchangeRate(ctx:Ctx,input:unknown):Promise<ExchangeRate>{
  const actor=await ledgerAuth(ctx,true),v=fields(input,[...PAIR,'rate_scaled','source','reference','confirm_large_change','idempotency_key']),f=facts(v,cairoToday(ctx.now)),key=await correctionKey('exchange_rate',v.idempotency_key),old=await byKey(ctx.db,key);
  if(old){if(old.created_by!==ctx.tx.actor||old.rate_scale!==FX_RATE_SCALE||old.rate_scaled!==f.rate_scaled||old.source!==f.source||old.status!==f.status||old.reference!==f.reference||PAIR.some(k=>old[k]!==f[k]))return conflict('exchange rate replay differs');return old;}
  // تدقيق ٣٠ M1+M3: نفس سياسة recordManualRate على USD→EGP — ممنوع مع سعر آلي مقبول لنفس اليوم، وقفزة فوق ٣٪ عن آخر سعر محتاجة تأكيد صريح، مع إعادة فحص الاتنين عند الـ commit.
  if(typeof v.confirm_large_change!=='boolean')return invalid('confirm_large_change must be boolean'); // إجباري على الاتجاهين (مراجعة جزء ١٨)
  let last:{id:string;rate_scaled:number}|null=null;
  const usdEgp=f.from_currency==='USD'&&f.to_currency==='EGP',LAST=lastSql(f.from_currency,f.to_currency);
  if(usdEgp){
    if(await ctx.db.prepare("SELECT 1 FROM exchange_rates WHERE from_currency='USD' AND to_currency='EGP' AND effective_date=?1 AND status='accepted' AND source NOT LIKE 'manual%' AND rate_scaled BETWEEN "+DIRECTION_BOUNDS['USD:EGP']![0]+" AND "+DIRECTION_BOUNDS['USD:EGP']![1]+"").bind(f.effective_date).first())return conflict('an automatic rate is available for that day');
    ctx.tx.assert("SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM exchange_rates WHERE from_currency='USD' AND to_currency='EGP' AND effective_date=?1 AND status='accepted' AND source NOT LIKE 'manual%' AND rate_scaled BETWEEN "+DIRECTION_BOUNDS['USD:EGP']![0]+" AND "+DIRECTION_BOUNDS['USD:EGP']![1]+")",[f.effective_date]);
  }
  // مقارنة الـ ٣٪ على الزوج بالظبط في الاتجاهين (M7) — الاتجاه العكسي كان بيعدّي من غير تأكيد؛ الافتراضي الأشد وقابل للعكس بقرار المالك.
  if(DIRECTION_BOUNDS[f.from_currency+':'+f.to_currency]){
    const NEXT=nextSql(f.from_currency,f.to_currency),next=await ctx.db.prepare(NEXT).bind(f.effective_date).first<{id:string;rate_scaled:number}>();
    last=await ctx.db.prepare(LAST).bind(f.effective_date).first<{id:string;rate_scaled:number}>();
    // بعيد عن الجار اللي قبله أو اللي بعده (نفس سياسة الكاتب اليدوي) ← تأكيد صريح.
    const far=(o:{rate_scaled:number}|null)=>!!o&&Math.abs(f.rate_scaled-o.rate_scaled)*100/o.rate_scaled>JUMP_PCT;
    if((far(last)||far(next))&&v.confirm_large_change!==true)return conflict('rate differs from the neighbouring rate by more than 3%: explicit confirmation required');
    if(last)ctx.tx.assert(`SELECT 1 WHERE (${idOnlySql(LAST)})=?2`,[f.effective_date,last.id]);
    else ctx.tx.assert(`SELECT 1 WHERE NOT EXISTS(${LAST})`,[f.effective_date]);
    if(next)ctx.tx.assert(`SELECT 1 WHERE (${idOnlySql(NEXT)})=?2`,[f.effective_date,next.id]);
    else ctx.tx.assert(`SELECT 1 WHERE NOT EXISTS(${NEXT})`,[f.effective_date]);
  }
  const row:ExchangeRate={id:ulid(),...f,rate_scale:FX_RATE_SCALE,created_at:ctx.now.toISOString(),created_by:ctx.tx.actor};
  guardActor(ctx,actor);
  ctx.tx.run('INSERT INTO exchange_rates(id,from_currency,to_currency,effective_date,rate_scaled,rate_scale,source,status,reference,idempotency_key_hash,created_at,created_by) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)',[row.id,row.from_currency,row.to_currency,row.effective_date,row.rate_scaled,row.rate_scale,row.source,row.status,row.reference,key,row.created_at,row.created_by],{entity:'exchange_rates',entityId:row.id,action:'create',after:row});
  try{await ctx.tx.commit();}catch(e){if(/billing_exchange_rate_conflict|billing_exchange_rate_invalid_or_missing_provenance|UNIQUE constraint failed: exchange_rates/i.test(String(e)))return conflict('exchange rate changed; retry exact request','record_changed');throw e;}
  return row;
}
export async function readExchangeRate(ctx:Ctx,id:unknown):Promise<ExchangeRate>{
  await ledgerAuth(ctx);const row=await ctx.db.prepare(`SELECT ${COLS} FROM exchange_rates WHERE id=?1`).bind(sourceId(id)).first<ExchangeRate>();
  if(!row)return conflict('exchange rate unavailable');return row;
}
// Exact pair/date only. No latest, inverse, fallback, conversion or approved-rate semantics.
export async function readExchangeRates(ctx:Ctx,input:unknown):Promise<ExchangeRate[]>{
  await ledgerAuth(ctx);const p=pair(fields(input,PAIR));
  const rows=(await ctx.db.prepare(`SELECT ${COLS} FROM exchange_rates WHERE from_currency=?1 AND to_currency=?2 AND effective_date=?3 ORDER BY id LIMIT 101`).bind(p.from_currency,p.to_currency,p.effective_date).all<ExchangeRate>()).results;
  if(rows.length>100)return conflict('exchange rate history exceeds read limit');return rows;
}
/** M5: newest effective dates first, for the rate table screen. Exact pair only; no conversion, inverse or fallback. */
export async function listExchangeRates(ctx:Ctx,input:unknown):Promise<ExchangeRate[]>{
  await ledgerReadAuth(ctx);const v=fields(input,['from_currency','to_currency','limit']),p=pair({...v,effective_date:'2000-01-01'}),limit=v.limit;
  if(typeof limit!=='number'||!Number.isSafeInteger(limit)||limit<1||limit>100)return invalid('invalid exchange rate limit');
  return (await ctx.db.prepare(`SELECT ${COLS} FROM exchange_rates WHERE from_currency=?1 AND to_currency=?2 AND status<>'held' ORDER BY effective_date DESC,id DESC LIMIT ?3`).bind(p.from_currency,p.to_currency,limit).all<ExchangeRate>()).results;
}
