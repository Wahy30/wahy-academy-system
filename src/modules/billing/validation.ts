// Partial Task 9 — Billing Slice 1 (A), UNREVIEWED.
import { ApiError, type ApiErrorReason } from '../../contracts/api';
import { PAYMENT_BODY_BYTES, readJson as sharedReadJson } from '../../shared/body';
import { CURRENCIES, type Currency } from '../../contracts/types';
import { isIsoDate } from '../../shared/time';
import { isUlid as isId } from '../../shared/ulid';
export { isId };
import { readConfig } from '../../config/read';
import { configDefinition } from '../../config/registry';
// Keep the legacy export as the registry default; new operations read the live value.
export const MAX_ALLOCATIONS:number=configDefinition('finance.max_allocations').default;
export const HARD_MAX_ALLOCATIONS=50, MAX_BODY_BYTES=PAYMENT_BODY_BYTES, MAX_PAGE_SIZE=100;
export async function allocationLimit(db:D1Database){return Math.min(HARD_MAX_ALLOCATIONS,await readConfig(db,'finance.max_allocations'));}
export function checkAllocationLimit(count:number,limit:number){if(count<1||count>Math.min(limit,HARD_MAX_ALLOCATIONS))return invalid('expected 1–'+Math.min(limit,HARD_MAX_ALLOCATIONS)+' allocations','field_invalid_format','allocations');}
export const invalid=(message:string,reasonCode?:ApiErrorReason,field?:string):never=>{throw new ApiError('validation',message,reasonCode,field);};
export const conflict=(message='payment conflicts with existing records',reasonCode?:ApiErrorReason,field?:string):never=>{throw new ApiError('conflict',message,reasonCode,field);};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function object(v:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))return invalid('invalid payment fields','field_unknown');
  return v as Record<string,unknown>;
}
function id(v:unknown,field:string):string{if(!isId(v))return invalid(field+' must be a ULID','field_invalid_format',field);return v;}
function amount(v:unknown):number{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<=0)return invalid('amount must be a positive integer in minor units','field_invalid_format','amount');return v;}
function opaque(v:unknown,field:string):string{if(typeof v!=='string'||!UUID.test(v))return invalid(field+' must be a random UUID v4','field_invalid_format',field);return v.toLowerCase();}
export interface AllocationInput{invoice_id:string;amount:number}
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
export function duplicateAck(value:unknown):boolean{if(value!==undefined&&typeof value!=='boolean')return invalid('duplicate_ack must be boolean','field_invalid_format','duplicate_ack');return value===true;}
export interface PaymentInput{family_id:string;amount:number;currency:Currency;paid_at:string;idempotency_key:string;txn_ref:string|null;allocations:AllocationInput[];duplicate_ack?:boolean;account_id?:string}
export function normalize(input:unknown,limit=MAX_ALLOCATIONS,replayCandidate=false,allowAck=false):PaymentInput{
  const v=object(input,['family_id','amount','currency','paid_at','idempotency_key','txn_ref','allocations',...(allowAck?['duplicate_ack','account_id']:[])]),ack=duplicateAck(v.duplicate_ack);
  const family_id=id(v.family_id,'family_id'),total=amount(v.amount);
  // M7: optional receiving account (cash, bank, gateway, wallet...). Omitted means the default 'cash' account.
  if(v.account_id!==undefined&&(typeof v.account_id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(v.account_id)))return invalid('account_id must be a ledger account id','field_invalid_format','account_id');
  if(!CURRENCIES.includes(v.currency as Currency))return invalid('explicit supported currency required','field_invalid_format','currency');
  // تاريخ السداد: الشاشة بتبعت ISO كامل بالمللي ثانية. بنقبل كمان التاريخ لوحده (يتحوّل لمنتصف ليل UTC)
  // وأي وقت كامل بمنطقة زمنية (Z أو +02:00) وبنطبّعه على ISO UTC، عشان الطلب يبقى صالح من أي عميل.
  const rawPaid=typeof v.paid_at==='string'?v.paid_at.trim():'';
  let paid_at:string;
  if(/^\d{4}-\d{2}-\d{2}$/.test(rawPaid)&&isIsoDate(rawPaid))paid_at=rawPaid+'T00:00:00.000Z';
  else if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(rawPaid)){
    // Date.parse بيقبل 24:00:00 ويحوّلها لليوم اللي بعده؛ بنرفضها زي 25:00.
    if(Number(rawPaid.slice(11,13))>23||Number(rawPaid.slice(14,16))>59||Number(rawPaid.slice(17,19))>59)return invalid('paid_at must be YYYY-MM-DD or a full ISO instant','paid_at_format','date');
    const t=Date.parse(rawPaid);
    if(!Number.isFinite(t)||!isIsoDate(rawPaid.slice(0,10)))return invalid('paid_at must be YYYY-MM-DD or a full ISO instant','paid_at_format','date');
    paid_at=new Date(t).toISOString();
  } else return invalid('paid_at must be YYYY-MM-DD or a full ISO instant','paid_at_format','date');
  // سنة أقل من 1000 = تاريخ مش حقيقي لدفعة، وDate.parse بيقبلها؛ بنرفضها بنفس السبب.
  if(Number(paid_at.slice(0,4))<1000)return invalid('paid_at must be YYYY-MM-DD or a full ISO instant','paid_at_format','date');
  // Conservative UUID-only references and allocation limit unconfirmed, owner to confirm.
  // No method_key policy, card data, notes or arbitrary transaction text in this slice.
  const idempotency_key=opaque(v.idempotency_key,'idempotency_key'),txn_ref=v.txn_ref===undefined||v.txn_ref===null?null:opaque(v.txn_ref,'txn_ref');
  // Parse a possible historical replay up to the invariant cap; check the current policy before any new write.
  if(!Array.isArray(v.allocations)||v.allocations.length<1||v.allocations.length>(replayCandidate?HARD_MAX_ALLOCATIONS:Math.min(limit,HARD_MAX_ALLOCATIONS)))return invalid('expected 1–'+Math.min(limit,HARD_MAX_ALLOCATIONS)+' allocations','field_invalid_format','allocations');
  const seen=new Set<string>();let remaining=total;
  const allocations=v.allocations.map((item:unknown)=>{
    const a=object(item,['invoice_id','amount']),invoice_id=id(a.invoice_id,'invoice_id'),n=amount(a.amount);
    if(seen.has(invoice_id))return invalid('duplicate invoice allocation','field_invalid_format','allocations');
    // الاتجاه مهم للرسالة: تخصيص أكبر من مبلغ الدفعة ≠ تخصيصات أقل من مبلغ الدفعة.
    if(n>remaining)return invalid('allocations must equal payment amount','allocation_exceeds_payment','allocations');
    seen.add(invoice_id);remaining-=n;return {invoice_id,amount:n};
  }).sort((a,b)=>a.invoice_id.localeCompare(b.invoice_id));
  // مجموع التخصيصات لازم يساوي مبلغ الدفعة: الباقي غير المخصص مالوش lot رصيد دائن (شوف التعليق في service.ts).
  if(remaining!==0)return invalid('allocations must equal payment amount','allocation_total_mismatch','allocations');
  return {family_id,amount:total,currency:v.currency as Currency,paid_at,idempotency_key,txn_ref,allocations,...(ack?{duplicate_ack:true}:{}),...(typeof v.account_id==='string'?{account_id:v.account_id}:{})};
}
export async function sha256(v:string):Promise<string>{
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
export const readJson=(req:Request)=>sharedReadJson(req,'payment');
