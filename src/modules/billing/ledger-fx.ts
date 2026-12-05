// M32 FX conversion and M33 owner current account. Fixed-shape journals built here; each journal is single-currency.
// FX conversion = two journals in one transaction: a USD leg (clearing up, USD account down) and an EGP leg (EGP account up,
// clearing down at the reference rate, the difference to the actual EGP received booked to fx_difference: debit = loss, credit = gain).
// Reference rate = latest USD to EGP rate on or before the posting date; without one the conversion is refused (record the rate first).
import { cairoToday } from '../../shared/time';
import { ledgerSourceOff } from '../../shared/reason-text';
import { isId,invalid,conflict } from './validation';
import type { Ctx } from './service';
import { fields,date,ledgerAuth,guardActor,ledgerConflict } from './ledger-common';
import { stageJournal } from './ledger-posting';
import { DIRECTION_BOUNDS as FX_BOUNDS,FX_RATE_SCALE } from './exchange-rates';
import type { Currency } from '../../contracts/types';

const CATEGORY_SQL="SELECT id FROM financial_category_history WHERE category_id='fc_fx_difference' AND active=1 ORDER BY version DESC LIMIT 1"; // latest active version (recordGatewayFee pattern), never a pinned id
interface Acct{id:string;code:string;account_type:string;active:number;is_cash_type:number}
// حسابات «تحت التحصيل لدى البوابات» (in-transit) مش بتتستخدم كطرف في تحويل عملة يدوي: الفلوس لسه ما وصلتش خزنة.
const IN_TRANSIT_CODE='gateway';
const amt=(v:unknown,what:string):number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?v:invalid(what+' must be a positive integer in minor units');
// أسماء عربية لمصادر اليومية: الرسالة مالهاش أي معرّف إنجليزي ظاهر للموظف (قاعدة أحمد في رسائل الخطأ).
const SOURCE_LABEL:Record<string,string>={fx_conversion:'تحويل عملة',opening_balance:'رصيد افتتاحي',account_transfer:'تحويل بين حسابين',gateway_fee:'رسوم البوابة',owner_drawings:'سحب المالك',owner_contributions:'إيداع المالك'};
async function requireSource(ctx:Ctx,code:string){
  if(!await ctx.db.prepare('SELECT 1 FROM financial_source_types WHERE code=?1 AND active=1').bind(code).first())return conflict(ledgerSourceOff(SOURCE_LABEL[code]??'اليومية'),'ledger_source_switched_off');
}
async function cashAccount(ctx:Ctx,id:unknown,what:string,opts:{noInTransit?:boolean}={}):Promise<string>{
  if(typeof id!=='string'||!id)return invalid(what+' account required');
  const a=await ctx.db.prepare('SELECT id,code,account_type,active,is_cash_type FROM ledger_accounts WHERE id=?1').bind(id).first<Acct>();
  if(!a||a.active!==1||a.account_type!=='asset'||a.is_cash_type!==1)return conflict(what+' account must be an active cash, bank or gateway account');
  // عيب 1030 (5 ديسمبر): التحويل اليدوي مايخرجش من حساب «تحت التحصيل» — الدفعة بتتحط على حساب طريقة الدفع، والتحصيل بيتقفل لما تتحول للنقدية.
  if(opts.noInTransit&&a.code===IN_TRANSIT_CODE)return conflict(what+' account is gateway clearing (in transit); move it to cash or bank first, it cannot be converted directly');
  return a.id;
}
const line=(account_id:string,currency:Currency,debit:number,credit:number,category_version_id:string|null=null)=>({account_id,category_version_id,currency,debit,credit,reverses_line_id:null});
const futureCheck=(ctx:Ctx,day:string)=>day>cairoToday(ctx.now)?invalid('posting date cannot be in the future'):day;

/** The EGP the USD amount is worth at the reference rate (BigInt: minor units times a 1e6-scaled rate can pass 2^53), rounded half up. */
export function expectedEgp(usdMinor:number,rateScaled:number):number{
  // Round half up on the magnitude, then apply the sign: a conversion and its exact negation differ only in sign.
  const neg=usdMinor<0;
  const n=(BigInt(neg?-usdMinor:usdMinor)*BigInt(rateScaled)+BigInt(FX_RATE_SCALE/2))/BigInt(FX_RATE_SCALE);
  if(n>BigInt(Number.MAX_SAFE_INTEGER))return invalid('converted amount too large');
  return neg?-Number(n):Number(n);
}
const FX_USD_EGP_BOUNDS=FX_BOUNDS['USD:EGP']!;
export async function convertCurrency(ctx:Ctx,input:unknown){
  const args=await ledgerAuth(ctx);await requireSource(ctx,'fx_conversion');
  const v=fields(input,['conversion_id','usd_account_id','egp_account_id','usd_amount','egp_amount','posting_date']);
  if(!isId(v.conversion_id))return invalid('conversion_id must be a ULID');
  const usdAcct=await cashAccount(ctx,v.usd_account_id,'USD',{noInTransit:true}),egpAcct=await cashAccount(ctx,v.egp_account_id,'EGP',{noInTransit:true});
  if(usdAcct===egpAcct)return invalid('conversion needs two different accounts');
  const usd=amt(v.usd_amount,'usd_amount'),egp=amt(v.egp_amount,'egp_amount'),day=futureCheck(ctx,date(v.posting_date));
  // Codex on PR #24: the reference rate persists with the conversion; a replay recomputes from the stored rate,
  // so a newer rate recorded between calls can never change the journal lines and break idempotent replay.
  const stored=await ctx.db.prepare('SELECT reference_rate_id FROM fx_conversion_rates WHERE conversion_id=?1').bind(v.conversion_id).first<{reference_rate_id:string}>();
  const rate=stored
    ?await ctx.db.prepare('SELECT id,rate_scaled FROM exchange_rates WHERE id=?1').bind(stored.reference_rate_id).first<{id:string;rate_scaled:number}>()
    // تدقيق ٣٠ M4: اختيار مرجع لتحويل جديد بيفشل مغلق ضد صفوف ما قبل الحارس — صف خارج حدود الاتجاه ميتختارش، بيتخطى لأحدث صف سليم. إعادة التشغيل من مرجع مخزن مبتتغيرش.
    :await ctx.db.prepare(`SELECT id,rate_scaled FROM exchange_rates WHERE from_currency='USD' AND to_currency='EGP' AND status<>'held' AND effective_date<=?1 AND rate_scaled BETWEEN ${FX_USD_EGP_BOUNDS[0]} AND ${FX_USD_EGP_BOUNDS[1]} ORDER BY effective_date DESC,id DESC LIMIT 1`).bind(day).first<{id:string;rate_scaled:number}>();
  if(!rate)return conflict('no USD to EGP reference rate on or before this date; record the rate first');
  const expected=expectedEgp(usd,rate.rate_scaled),diff=expected-egp; // > 0 loss, < 0 gain
  guardActor(ctx,args);
  // Codex re-review on PR #24: a replay reuses the posted journal's category snapshot; only new conversions resolve the latest active version.
  const catVersion=diff!==0?(stored
    ?(await ctx.db.prepare("SELECT l.category_version_id AS id FROM journal_lines l JOIN journal_entries j ON j.id=l.entry_id WHERE j.source_type='fx_conversion' AND j.source_id=?1 AND j.posting_kind='egp_leg' AND l.category_version_id IS NOT NULL LIMIT 1").bind(v.conversion_id).first<{id:string|null}>())?.id??null
    :(await ctx.db.prepare(CATEGORY_SQL).first<{id:string}>())?.id??null):null;
  if(diff!==0&&!catVersion)return conflict('fx_difference category unavailable');
  if(!stored)ctx.tx.run('INSERT INTO fx_conversion_rates(conversion_id,reference_rate_id,created_at,created_by) VALUES(?1,?2,?3,?4)',[v.conversion_id,rate.id,ctx.now.toISOString(),ctx.tx.actor],{entity:'fx_conversion_rates',entityId:v.conversion_id,action:'create',after:{reference_rate_id:rate.id}});
  const usdLeg=await stageJournal(ctx,{source_type:'fx_conversion',source_id:v.conversion_id,posting_kind:'usd_leg',posting_date:day,currency:'USD',reversal_of:null,
    lines:[line('la_fx_clearing','USD',usd,0),line(usdAcct,'USD',0,usd)]});
  const egpLines=[line(egpAcct,'EGP',egp,0),line('la_fx_clearing','EGP',0,expected)];
  if(diff>0)egpLines.push(line('la_fx_difference','EGP',diff,0,catVersion));
  if(diff<0)egpLines.push(line('la_fx_difference','EGP',0,-diff,catVersion));
  const egpLeg=await stageJournal(ctx,{source_type:'fx_conversion',source_id:v.conversion_id,posting_kind:'egp_leg',posting_date:day,currency:'EGP',reversal_of:null,lines:egpLines});
  if(ctx.tx.pending>0){
    try{await ctx.tx.commit();}catch(e){if(ledgerConflict(e))return conflict('conversion conflicts with existing records');throw e;}
  }
  return {usd_journal_id:usdLeg.journal_id,egp_journal_id:egpLeg.journal_id,reference_rate_id:rate.id,reference_rate_scaled:rate.rate_scaled,expected_egp:expected,difference:diff,kind:diff>0?'loss':diff<0?'gain':'none'};
}

/** M33: owner only. Drawing = the owner takes money out; contribution = the owner puts money in. Neither is expense or revenue. */
async function ownerMove(ctx:Ctx,input:unknown,kind:'drawing'|'contribution'){
  const args=await ledgerAuth(ctx,true);await requireSource(ctx,'owner_'+kind);
  const v=fields(input,['transaction_id','account_id','currency','amount','posting_date']);
  if(!isId(v.transaction_id))return invalid('transaction_id must be a ULID');
  if(v.currency!=='USD'&&v.currency!=='EGP')return invalid('explicit supported currency required');
  const acct=await cashAccount(ctx,v.account_id,'owner money'),amount=amt(v.amount,'amount'),day=futureCheck(ctx,date(v.posting_date)),c=v.currency as Currency;
  guardActor(ctx,args);
  const lines=kind==='drawing'?[line('la_owner_current',c,amount,0),line(acct,c,0,amount)]:[line(acct,c,amount,0),line('la_owner_current',c,0,amount)];
  const r=await stageJournal(ctx,{source_type:'owner_'+kind,source_id:v.transaction_id,posting_kind:kind,posting_date:day,currency:c,reversal_of:null,lines});
  if(ctx.tx.pending>0){try{await ctx.tx.commit();}catch(e){if(ledgerConflict(e))return conflict('owner transaction conflicts with existing records');throw e;}}
  return r;
}
export const recordOwnerDrawing=(ctx:Ctx,input:unknown)=>ownerMove(ctx,input,'drawing');
export const recordOwnerContribution=(ctx:Ctx,input:unknown)=>ownerMove(ctx,input,'contribution');