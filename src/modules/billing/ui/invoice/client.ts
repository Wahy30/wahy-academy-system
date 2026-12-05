import { api,HttpError,type Me } from '../../../../web/api';
import { canOpenPage,permissionScope } from '../../../../web/access';
import { listFamilies,getFamily } from '../../../families/ui/client';
import { PACKAGE_LABELS,LIST_LIMIT_MAX } from '../../../subscriptions/keys';
import { isIsoDate } from '../../../../shared/time';
import { validId,validCurrency } from '../client';
import { cap,minor,preview,sameFacts,confirmationProblem } from './validation';
import { SIBLING_MODES,SIBLING_SCOPES,type SiblingPolicy } from '../../../../shared/sibling-discount';
import type { DraftInput,DraftView,FamilyChoice,FamilyData,InvoiceSubscription,Policy,Reason } from './types';
const denied=()=>new HttpError(403,'forbidden'),bad=()=>new HttpError(500,'internal');
export const CREATE_CONFLICTS={'subscription ended before the invoice period':'اشتراك في الفاتورة انتهى أو اتوقف قبل الفترة دي. شيله من البنود أو غيّر الفترة.','subscription currency differs from the draft currency':'اشتراك في الفاتورة عملته مختلفة عن عملة الفاتورة. اختار اشتراكات بنفس العملة بس.','subscription does not belong to this family':'اشتراك في الفاتورة مش تبع الأسرة دي.','subscription starts after the invoice period':'اشتراك في الفاتورة بيبدأ بعد الفترة دي.','subscription unavailable':'اشتراك في الفاتورة اتحذف أو مش متاح.','invoice draft replay differs':'بيانات إعادة الحفظ أو الحساب مختلفة عن الطلب الأصلي. راجع المسودة المحفوظة. مفيش مفتاح بديل هيتعمل تلقائيًا.'} as const;
export const CONFIRM_CONFLICTS={'invoice period already issued':'الفاتورة متصدرتش: فيه فاتورة للأسرة في فترة متداخلة. راجع الفواتير الصادرة، ولو عايز تصدر فترة مختلفة الغي المسودة وابدأ بفترة تانية.','invoice ledger source disabled':'تسجيل الفواتير في دفتر الحسابات مقفول دلوقتي، فالفاتورة متصدرتش. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات».'} as const;
export const CREATE_CONFLICT='تعذر حفظ المسودة بسبب تعارض في السجل. راجع السجل المحاسبي قبل ما تعمل مسودة تانية. مفيش مفتاح بديل هيتعمل تلقائيًا.';
export const RECORD_CONFLICT='تعذر إكمال العملية بسبب تعارض في السجل. راجع حالة المسودة والفترة المحاسبية. النظام مش بيحدد سبب التعارض بدقة.';
export function invoiceConflictMessage(e:unknown){return e instanceof HttpError&&e.status===409&&e.code==='conflict'?e.safeConflictMessage:undefined;}
async function request<T>(method:string,path:string,body:unknown,signal:AbortSignal):Promise<T>{try{return await api<T>(method,path,body,signal,method==='POST'&&(path==='/billing/invoice-drafts'||path.endsWith('/revise'))?CREATE_CONFLICTS:method==='POST'&&path.endsWith('/confirm')?CONFIRM_CONFLICTS:undefined);}catch(e){if(e instanceof HttpError&&e.status===404)throw new HttpError(404,'not_found');if(e instanceof HttpError&&e.status===403&&e.code!=='csrf')throw new HttpError(403,'forbidden');if(e instanceof HttpError&&e.status===409)throw e.code==='conflict'?e:new HttpError(409,'conflict');if(e instanceof HttpError&&e.status===400)throw new HttpError(400,'validation');throw e;}}
const guard=(me:Me)=>{if(!canOpenPage(me,'issueInvoice'))throw denied();};
const text=(v:unknown)=>typeof v==='string'&&v.trim()?v:null;
const object=(v:unknown):Record<string,unknown>|null=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
const path=(id:string)=>{if(!validId(id))throw new HttpError(400,'validation');return '/billing/invoice-drafts/'+encodeURIComponent(id);};
export async function policy(me:Me,signal:AbortSignal):Promise<Policy>{
  guard(me);const r=object(await api<unknown>('GET','/billing/invoice-discount-policy',undefined,signal));
  if(!r||r.actor_role!==me.user.role||(r.actor_role!=='owner'&&r.actor_role!=='admin')||!cap(r.cap_bps)||!cap(r.standard_cap_bps)||(r.actor_role==='admin'&&r.cap_bps!==r.standard_cap_bps))throw bad();
  return {actor_role:r.actor_role,cap_bps:r.cap_bps,standard_cap_bps:r.standard_cap_bps,...(sibling(r.sibling)?{sibling:r.sibling}:{})};
}
// Sibling discount policy (Q39). Anything malformed is treated as off; the server still enforces the cap.
function sibling(v:unknown):v is SiblingPolicy{const o=object(v),f=object(o?.fixed);return !!o&&!!f&&(SIBLING_MODES as readonly unknown[]).includes(o.mode)&&(SIBLING_SCOPES as readonly unknown[]).includes(o.scope)&&cap(o.bps)&&Number.isSafeInteger(f.USD)&&(f.USD as number)>=0&&Number.isSafeInteger(f.EGP)&&(f.EGP as number)>=0;}
export async function families(me:Me,signal:AbortSignal,cursor?:string,name?:string):Promise<{rows:FamilyChoice[];next:string|null}>{
  guard(me);if(permissionScope(me,'families.read')!=='all')throw denied();
  const r=await listFamilies(me,{stage:'',phone:'',...(name?{name}:{}),...(cursor?{cursor}:{})},signal);if(!r||!Array.isArray(r.families)||(r.next_cursor!==null&&typeof r.next_cursor!=='string'))throw bad();
  // صف واحد بمعرّف مش ULID (بيانات اختبار اتزرعت في الستيدج) مش بيسقّط الشاشة كلها: المعرّف ده السيرفر بيرفضه
  // أصلًا فمستحيل يتفوتر، فبيتشال من الاختيار بدل ما «إصدار فاتورة» تبقى غير متاحة للمالك (QA 5 ديسمبر).
  const rows=r.families.filter(f=>!!f&&validId(f.id)).map(f=>({id:f.id,name:text(f.parent_name)}));
  return {rows,next:r.next_cursor};
}
export async function familyData(me:Me,id:string,signal:AbortSignal):Promise<FamilyData>{
  guard(me);if(!validId(id)||permissionScope(me,'families.read')!=='all'||permissionScope(me,'subscriptions.read')!=='all')throw denied();
  const card=await getFamily(me,id,signal);
  if(card.family.deleted_at!==null||card.family.merged_into_id!==null||card.family.anonymized_at!==null||!Array.isArray(card.children))throw new HttpError(404,'not_found');
  const r=object(await api<unknown>('GET','/subscriptions?'+new URLSearchParams({family_id:id,limit:String(LIST_LIMIT_MAX)}),undefined,signal));
  if(!r||!Array.isArray(r.subscriptions)||r.subscriptions.length>LIST_LIMIT_MAX)throw bad();
  const subscriptions:InvoiceSubscription[]=[],seen=new Set<string>();
  for(const value of r.subscriptions){const s=object(value);if(!s||s.family_id!==id||!validId(s.id)||seen.has(s.id)||!isIsoDate(s.start_date)||(s.end_date!==null&&!isIsoDate(s.end_date)))throw bad();
    seen.add(s.id);const child=card.children.find(c=>c.id===s.child_id),pkg=object(s.package),key=text(pkg?.key);
    if(!child)throw bad();subscriptions.push({id:s.id,childName:text(child.name),packageKey:key&&Object.hasOwn(PACKAGE_LABELS,key)?key:null,packageName:key&&Object.hasOwn(PACKAGE_LABELS,key)?PACKAGE_LABELS[key]??null:null,currency:validCurrency(s.currency)?s.currency:null,agreedAmount:minor(s.agreed_amount,1)?s.agreed_amount:null,start:s.start_date,end:s.end_date});
  }
  // «بدون اسم» يعني الـ API قال null أو نص فاضي صراحة. حقل ناقص أو نوعه غلط = رد تالف، مش أسرة بدون اسم (fail closed).
  const pn:unknown=(card.family as {parent_name?:unknown}).parent_name;if(pn!==null&&typeof pn!=='string')throw bad();
  return {family:{id,name:text(pn)},subscriptions,limitReached:r.subscriptions.length===LIST_LIMIT_MAX};
}
function ack(r:unknown,key:'draft_id'|'invoice_id'){const o=object(r),id=o?.[key];if(!validId(id))throw bad();return id;}
export async function saveDraft(me:Me,input:DraftInput,p:Policy,key:string,signal:AbortSignal){guard(me);if(!preview(input,p).ok||typeof key!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key))throw new HttpError(400,'validation');return ack(await request<unknown>('POST','/billing/invoice-drafts',{...input,idempotency_key:key.toLowerCase()},signal),'draft_id');}
export async function reviseDraft(me:Me,id:string,input:DraftInput,p:Policy,reason:Reason,signal:AbortSignal){guard(me);if(!preview(input,p).ok)throw new HttpError(400,'validation');return ack(await request<unknown>('POST',path(id)+'/revise',{reason_code:reason,draft:input},signal),'draft_id');}
export async function cancelDraft(me:Me,id:string,reason:Reason,signal:AbortSignal){guard(me);const result=ack(await request<unknown>('POST',path(id)+'/cancel',{reason_code:reason},signal),'draft_id');if(result!==id)throw bad();return result;}
// Only fixed local messages, never arbitrary server error text.
export class InvoiceConfirmValidation extends HttpError {constructor(readonly safeMessage:string){super(400,'validation');}}
export async function confirmDraft(me:Me,draft:DraftView,signal:AbortSignal){
  guard(me);if(draft.status!=='draft'||!validId(draft.id))throw new HttpError(409,'conflict');
  const current=await policy(me,signal),problem=confirmationProblem(draft,current);if(problem)throw new InvoiceConfirmValidation(problem);
  try{return ack(await request<unknown>('POST',path(draft.id)+'/confirm',{},signal),'invoice_id');}
  catch(e){if(e instanceof HttpError&&e.status===400)throw new InvoiceConfirmValidation('النظام رفض تأكيد المسودة. راجع حد الخصم المسموح للحساب الحالي، ممكن الخصم عدّى السقف أو فيه بيانات مش صحيحة.');throw e;}
}
export async function readDraft(me:Me,id:string,signal:AbortSignal):Promise<DraftView>{
  guard(me);const r=await api<DraftView>('GET',path(id),undefined,signal);
  if(!r||r.id!==id||!['draft','superseded','cancelled','confirmed','voided','returned'].includes(r.status)||!minor(r.version,1)||!cap(r.cap_bps)||!Array.isArray(r.lines)||!r.lines.every(l=>l&&typeof l==='object')||(r.invoice_id!==null&&!validId(r.invoice_id))||(r.status==='confirmed'&&!r.invoice_id))throw bad();
  const p:Policy={actor_role:me.user.role==='owner'?'owner':'admin',cap_bps:r.cap_bps,standard_cap_bps:r.cap_bps};
  const check=preview({family_id:r.family_id,period_start:r.period_start,period_end:r.period_end,due_date:r.due_date,currency:r.currency,discount:{mode:r.discount_mode,value:r.discount_value},lines:r.lines.map(l=>({subscription_id:l.subscription_id,currency:l.currency,amount:l.amount,discount:{mode:l.discount_mode,value:l.discount_value}}))},p);
  if(!check.ok||!sameFacts(check.facts,r))throw bad();
  return {...check.facts,id:r.id,status:r.status,version:r.version,invoice_id:r.invoice_id,standard_cap_bps:cap(r.standard_cap_bps)?r.standard_cap_bps:null,owner_override:r.owner_override===0||r.owner_override===1?r.owner_override:null};
}
