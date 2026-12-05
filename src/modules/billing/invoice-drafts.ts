// Phase C pilot, explicit amounts only; unconfirmed, owner to confirm; reviewed by ChatGPT only.
import { CURRENCIES,type Currency } from '../../contracts/types';
import { ulid } from '../../shared/ulid';
import { cairoToday } from '../../shared/time';
import { LIVE_FAMILY_SQL } from './queries';
import type { Ctx } from './service';
import { conflict,invalid } from './validation';
import { fields,sourceId,date,ledgerAuth,guardActor } from './ledger-common';

export const DISCOUNT_CAP_KEY='finance.invoice_discount_cap_bps';
export const UNCONFIRMED_DISCOUNT_CAP_BPS=2000;
export const OWNER_DISCOUNT_CAP_KEY='finance.invoice_discount_owner_cap_bps';
interface DiscountPolicy{cap_bps:number;standard_cap_bps:number;actor_role:'owner'|'admin'}
interface DiscountDecision extends DiscountPolicy{owner_override:0|1}
export type DiscountMode='amount'|'bps';
export type Reason='correction'|'duplicate'|'service_cancelled'|'other';
export type DraftStatus='draft'|'superseded'|'cancelled'|'confirmed'|'voided'|'returned';
interface Discount{mode:DiscountMode;value:number}
export interface DraftLine{subscription_id:string;currency:Currency;amount:number;discount_mode:DiscountMode;discount_value:number;line_discount:number;invoice_discount:number}
export interface DraftFacts{family_id:string;period_start:string;period_end:string;due_date:string;invoice_date:string;currency:Currency;subtotal:number;discount_mode:DiscountMode;discount_value:number;invoice_discount:number;discount_total:number;total:number;cap_bps:number;lines:DraftLine[]}
export interface DraftRow extends Omit<DraftFacts,'lines'>{id:string;root_id:string;parent_id:string|null;reference:string|null;status:DraftStatus;version:number;invoice_id:string|null;standard_cap_bps:number|null;owner_override:0|1|null}
const CAP_SQL="SELECT value_json FROM settings WHERE key=?1 AND deleted_at IS NULL";
async function readCap(ctx:Ctx,key:string,fallback:number){
  const raw=(await ctx.db.prepare(CAP_SQL).bind(key).first<{value_json:string}>())?.value_json??null;
  let cap:unknown=fallback;
  if(raw!==null){try{cap=JSON.parse(raw);}catch{return conflict('invalid invoice discount cap','invalid_state');}}
  if(typeof cap!=='number'||!Number.isSafeInteger(cap)||cap<0||cap>10000)return conflict('invalid invoice discount cap','invalid_state');
  ctx.tx.assert("SELECT 1 WHERE (SELECT value_json FROM settings WHERE key=?1 AND deleted_at IS NULL) IS ?2",[key,raw]);
  return cap;
}
export async function discountPolicy(ctx:Ctx,actor:string[]):Promise<DiscountPolicy>{
  const role=actor[1];if(role!=='owner'&&role!=='admin')return conflict('invalid discount actor','not_permitted');
  const standard=await readCap(ctx,DISCOUNT_CAP_KEY,UNCONFIRMED_DISCOUNT_CAP_BPS),owner=await readCap(ctx,OWNER_DISCOUNT_CAP_KEY,10000);
  return {actor_role:role,standard_cap_bps:standard,cap_bps:role==='owner'?owner:standard};
}
export function discountDecision(policy:DiscountPolicy,v:Pick<DraftFacts,'discount_total'|'subtotal'>):DiscountDecision{
  enforceCap(v.discount_total,v.subtotal,policy.cap_bps);
  return {...policy,owner_override:BigInt(v.discount_total)*10000n>BigInt(v.subtotal)*BigInt(policy.standard_cap_bps)?1:0};
}
function minor(v:unknown,min=0):number{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<min||Object.is(v,-0))return invalid('invalid invoice minor amount','field_invalid_format');return v;}
function discount(v:unknown):Discount{
  const x=fields(v,['mode','value']),value=minor(x.value);
  if((x.mode!=='amount'&&x.mode!=='bps')||(x.mode==='bps'&&value>10000))return invalid('invalid invoice discount','field_invalid_format');
  return {mode:x.mode,value};
}
const present=(v:unknown,k:string)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.prototype.hasOwnProperty.call(v,k);
function computed(d:Discount,base:number){const n=d.mode==='amount'?d.value:Number((BigInt(base)*BigInt(d.value)+5000n)/10000n);if(n>base)return invalid('discount exceeds base','field_invalid_format');return n;}
export function enforceCap(total:number,subtotal:number,cap:number){if(BigInt(total)*10000n>BigInt(subtotal)*BigInt(cap))return invalid('invoice discount cap exceeded','field_invalid_format');}
export function reason(v:unknown):Reason{if(v!=='correction'&&v!=='duplicate'&&v!=='service_cancelled'&&v!=='other')return invalid('explicit correction reason required','field_invalid_format');return v;}
export function normalizeDraft(input:unknown,cap:number,today:string=cairoToday(new Date())):DraftFacts{
  const keys=['family_id','period_start','period_end','due_date','currency','discount','lines'],
    v=fields(input,present(input,'invoice_date')?[...keys,'invoice_date']:keys),family_id=sourceId(v.family_id),period_start=date(v.period_start),period_end=date(v.period_end),due_date=date(v.due_date),
    // تاريخ الفاتورة = تاريخ القيد (قرار 5 ديسمبر). افتراضيًا النهاردة بتوقيت القاهرة، وقابل للتعديل.
    invoice_date=v.invoice_date===undefined?today:date(v.invoice_date);
  if(period_end<=period_start||!CURRENCIES.includes(v.currency as Currency)||!Array.isArray(v.lines)||v.lines.length<1||v.lines.length>20)return invalid('invalid invoice draft','field_invalid_format');
  // QA 5 ديسمبر (C3/V4): الاستحقاق مينفعش يسبق بداية الفترة — فحص على السيرفر، مش على الواجهة بس.
  if(due_date<period_start)return invalid('invoice due date precedes the period start','field_invalid_format','due_date');
  const currency=v.currency as Currency,d=discount(v.discount),seen=new Set<string>();
  let subtotal=0,lineTotal=0;
  const lines=Array.from(v.lines,(raw:unknown):DraftLine=>{
    const l=fields(raw,['subscription_id','currency','amount','discount']),id=sourceId(l.subscription_id),amount=minor(l.amount,1),ld=discount(l.discount),line_discount=computed(ld,amount);
    if(l.currency!==currency||seen.has(id))return invalid('duplicate subscription or mixed currency','duplicate_record');seen.add(id);
    subtotal+=amount;lineTotal+=line_discount;if(!Number.isSafeInteger(subtotal)||!Number.isSafeInteger(lineTotal))return invalid('invoice total exceeds safe integer','field_invalid_format');
    return {subscription_id:id,currency,amount,discount_mode:ld.mode,discount_value:ld.value,line_discount,invoice_discount:0};
  }).sort((a,b)=>a.subscription_id<b.subscription_id?-1:a.subscription_id>b.subscription_id?1:0);
  const invoice_discount=computed(d,subtotal-lineTotal),discount_total=lineTotal+invoice_discount,total=subtotal-discount_total;
  if(total<=0)return invalid('invoice total must be positive','field_invalid_format');enforceCap(discount_total,subtotal,cap);
  // Allocate the explicit invoice-level discount deterministically against remaining line net, integer only.
  let left=invoice_discount;for(const l of lines){l.invoice_discount=Math.min(left,l.amount-l.line_discount);left-=l.invoice_discount;}
  return {family_id,period_start,period_end,due_date,invoice_date,currency,subtotal,discount_mode:d.mode,discount_value:d.value,invoice_discount,discount_total,total,cap_bps:cap,lines};
}
export const draftRow=(db:D1Database,id:string)=>db.prepare("SELECT d.*,h.status,h.version,(SELECT issued.invoice_id FROM invoice_draft_history issued WHERE issued.draft_id=d.id AND issued.status='confirmed') AS invoice_id FROM invoice_drafts d JOIN invoice_draft_state h ON h.draft_id=d.id WHERE d.id=?1").bind(id).first<DraftRow>();
export const draftLines=async(db:D1Database,id:string)=>(await db.prepare('SELECT subscription_id,currency,amount,discount_mode,discount_value,line_discount,invoice_discount FROM invoice_draft_lines WHERE draft_id=?1 ORDER BY subscription_id').bind(id).all<DraftLine>()).results;
export const draftInput=(d:DraftRow,lines:DraftLine[])=>({family_id:d.family_id,period_start:d.period_start,period_end:d.period_end,due_date:d.due_date,invoice_date:d.invoice_date,currency:d.currency,discount:{mode:d.discount_mode,value:d.discount_value},lines:lines.map(l=>({subscription_id:l.subscription_id,currency:l.currency,amount:l.amount,discount:{mode:l.discount_mode,value:l.discount_value}}))});
export function guardDraft(ctx:Ctx,d:DraftRow){
  ctx.tx.assert('SELECT 1 FROM invoice_drafts d JOIN invoice_draft_state h ON h.draft_id=d.id WHERE d.id=?1 AND d.family_id=?2 AND h.version=?3 AND h.status=?4',[d.id,d.family_id,d.version,d.status]);
}
export function history(ctx:Ctx,id:string,version:number,status:DraftStatus,invoiceId:string|null=null,why:Reason|null=null,decision?:DiscountDecision){
  const h=ulid();ctx.tx.run('INSERT INTO invoice_draft_history(id,draft_id,version,status,invoice_id,reason_code,created_at,created_by,cap_bps,standard_cap_bps,actor_role,owner_override) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)',[h,id,version,status,invoiceId,why,ctx.now.toISOString(),ctx.tx.actor,decision?.cap_bps??null,decision?.standard_cap_bps??null,decision?.actor_role??null,decision?.owner_override??null],{entity:'invoice_draft_history',entityId:h,action:status,after:{draft_id:id,version,status,invoice_id:invoiceId,reason_code:why,...decision}});
}
/** FIN-37: نفس شروط trigger billing_draft_line_insert_guard_3، لكن بتسمّي السبب الحقيقي لكل بند بدل رسالة التعارض العامة. الـ trigger يفضل خط الدفاع الأخير. */
async function lineCauses(ctx:Ctx,v:DraftFacts){
  for(const l of v.lines){
    const s=await ctx.db.prepare('SELECT family_id,currency,start_date,end_date,deleted_at FROM subscriptions WHERE id=?1').bind(l.subscription_id).first<{family_id:string;currency:string;start_date:string;end_date:string|null;deleted_at:string|null}>();
    if(!s||s.deleted_at!==null)return conflict('subscription unavailable','invalid_state');
    if(s.family_id!==v.family_id)return conflict('subscription does not belong to this family','invalid_state');
    if(s.currency!==v.currency)return conflict('subscription currency differs from the draft currency','invalid_state');
    if(s.start_date>=v.period_end)return conflict('subscription starts after the invoice period','invalid_state');
    if(s.end_date!==null&&(s.end_date<=v.period_start||s.end_date<=s.start_date))return conflict('subscription ended before the invoice period','invalid_state');
  }
}
export async function stageDraft(ctx:Ctx,v:DraftFacts,policy:DiscountPolicy,parent?:DraftRow,reference?:string){
  const decision=discountDecision(policy,v);if(v.cap_bps!==decision.cap_bps)return conflict('draft discount policy differs','record_changed');
  if(!await ctx.db.prepare(LIVE_FAMILY_SQL).bind(v.family_id).first())return conflict('family unavailable','invalid_state');
  ctx.tx.assert(LIVE_FAMILY_SQL,[v.family_id]);
  await lineCauses(ctx,v);
  const id=ulid(),root=parent?.root_id??id,at=ctx.now.toISOString();
  ctx.tx.run('INSERT INTO invoice_drafts(id,family_id,root_id,parent_id,reference,period_start,period_end,due_date,invoice_date,currency,subtotal,discount_mode,discount_value,invoice_discount,discount_total,total,cap_bps,created_at,created_by,updated_at,standard_cap_bps,owner_override) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?21,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?17,?19,?20)',[id,v.family_id,root,parent?.id??null,reference??null,v.period_start,v.period_end,v.due_date,v.currency,v.subtotal,v.discount_mode,v.discount_value,v.invoice_discount,v.discount_total,v.total,v.cap_bps,at,ctx.tx.actor,decision.standard_cap_bps,decision.owner_override,v.invoice_date],{entity:'invoice_drafts',entityId:id,action:'create',after:{family_id:v.family_id,root_id:root,parent_id:parent?.id??null,currency:v.currency,total:v.total,discount_total:v.discount_total,...decision}});
  for(const l of v.lines){const lid=ulid();ctx.tx.run('INSERT INTO invoice_draft_lines(id,draft_id,subscription_id,currency,amount,discount_mode,discount_value,line_discount,invoice_discount,created_at,created_by) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)',[lid,id,l.subscription_id,l.currency,l.amount,l.discount_mode,l.discount_value,l.line_discount,l.invoice_discount,at,ctx.tx.actor],{entity:'invoice_draft_lines',entityId:lid,action:'create',after:{draft_id:id,...l}});}
  history(ctx,id,1,'draft',null,null,decision);return {draft_id:id};
}
export async function commitDraft(ctx:Ctx){try{await ctx.tx.commit();}catch(e){if(/billing_draft_(conflict|immutable)|billing_issuance_conflict|ledger_.*conflict|UNIQUE constraint failed: invoice_draft/i.test(String(e)))return conflict('invoice draft conflicts with existing records','record_changed');throw e;}}
export async function createInvoiceDraft(ctx:Ctx,input:unknown){
  const actor=await ledgerAuth(ctx),policy=await discountPolicy(ctx,actor),v=normalizeDraft(input,policy.cap_bps,cairoToday(ctx.now));guardActor(ctx,actor);
  const r=await stageDraft(ctx,v,policy);await commitDraft(ctx);return r;
}
export async function reviseInvoiceDraft(ctx:Ctx,input:unknown){
  const actor=await ledgerAuth(ctx),x=fields(input,['draft_id','reason_code','draft']),id=sourceId(x.draft_id),why=reason(x.reason_code),d=await draftRow(ctx.db,id);
  if(!d||d.status!=='draft')return conflict('draft unavailable','invalid_state');
  const policy=await discountPolicy(ctx,actor),v=normalizeDraft(x.draft,policy.cap_bps,cairoToday(ctx.now));
  if(v.family_id!==d.family_id||v.currency!==d.currency||v.period_start!==d.period_start||v.period_end!==d.period_end)return invalid('draft revision cannot change family, currency or period','record_changed');
  guardActor(ctx,actor);guardDraft(ctx,d);history(ctx,id,2,'superseded',null,why);
  const r=await stageDraft(ctx,v,policy,d);await commitDraft(ctx);return r;
}
export async function cancelInvoiceDraft(ctx:Ctx,input:unknown){
  const actor=await ledgerAuth(ctx),x=fields(input,['draft_id','reason_code']),id=sourceId(x.draft_id),why=reason(x.reason_code),d=await draftRow(ctx.db,id);
  if(!d||d.status!=='draft')return conflict('draft unavailable','invalid_state');
  guardActor(ctx,actor);guardDraft(ctx,d);history(ctx,id,2,'cancelled',null,why);await commitDraft(ctx);return {draft_id:id};
}
export async function readInvoiceDraft(ctx:Ctx,input:unknown){
  await ledgerAuth(ctx);const id=sourceId(input),d=await draftRow(ctx.db,id);if(!d)return conflict('draft unavailable','invalid_state');return {...d,lines:await draftLines(ctx.db,id)};
}
