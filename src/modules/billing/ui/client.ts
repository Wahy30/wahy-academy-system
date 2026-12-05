import { CURRENCIES, type Currency } from '../../../contracts/types';
import { permissionScope, can } from '../../../web/access';
import { api, HttpError, type Me } from '../../../web/api';
import { LIST_MOBILE_MAX_WIDTH, LIST_PAGE_SIZE_DESKTOP, LIST_PAGE_SIZE_MOBILE, listPageSize } from '../../../web/list/page-size';
export type InvoiceStatus='open'|'partial'|'paid'|'void';
export type RequestStatus='pending'|'confirmed'|'rejected';
// QA 5 ديسمبر: إصدار مسودة من صفحتها كان بيوريّ «السجل ده موجود قبل كده» أو تعارض مبهم. الرسالة لازم تقول السبب الحقيقي.
export const DRAFT_NOT_ISSUABLE='الفاتورة متصدرتش: المسودة مش قابلة للإصدار دلوقتي — غالبًا اتستبدلت بتصحيح أو اتلغت، أو فيه فاتورة تانية للأسرة في نفس الفترة. راجع قايمة المسودات والفواتير الصادرة قبل المحاولة تاني.';
export function draftIssueFailure(e:unknown):unknown{
  return e instanceof HttpError&&e.status===409&&e.code==='conflict'&&!e.safeConflictMessage?new HttpError(409,'conflict',undefined,DRAFT_NOT_ISSUABLE):e;
}
export interface Invoice {id:string;family_id:string;period_start:string;period_end:string;due_date:string;currency:Currency;total:number;status:InvoiceStatus;family_name?:string|null;family_name_state?:string|null;paid_amount?:number|null;settled?:number|null;allocated?:number|null;remaining?:number|null;reference?:string|null;origin_invoice_id?:string|null;was_returned?:boolean;replacement_reference?:string|null}
export interface Payment {id:string;family_id:string;reference?:string|null;kind:'payment'|'refund';amount:number;currency:Currency;paid_at:string;family_name?:string|null;family_name_state?:string|null}
export interface Allocation {invoice_id:string;amount:number;/** رقم الفاتورة المقروء — المعرّف الداخلي مبيظهرش للموظف. */invoice_reference?:string|null}
export interface RecordedAllocation extends Allocation {status:'partial'|'paid'}
export interface Receipt {payment_id:string;reference?:string|null;amount:number;currency:Currency;allocations:RecordedAllocation[]}
export interface PaymentRequest {id:string;family_id:string;amount:number;currency:Currency;paid_at:string;status:RequestStatus;created_by:string;reason_code:string|null;confirmed_payment_id:string|null;confirmed_payment_reference?:string|null;allocations:Allocation[]}
export interface RequestAck {request_id:string;status:RequestStatus}
export interface Reason {code:string;label:string;active:boolean;requires_note:boolean}
export interface Page<T> {rows:T[];next_cursor:string|null;total?:number;future_total?:{currency:Currency;count:number;total:number}[]}
export interface Draft {family_id:string;amount:number;currency:Currency;paid_at:string;idempotency_key:string;allocations:Allocation[];duplicate_ack?:true;account_id?:string}
/** QA-I13: the server warns on an equal payment (same family, currency, amount and invoice split within 7 days). A person can confirm it is a separate installment. */
export const DUPLICATE_WARNING='فيه دفعة تانية بنفس المبلغ ونفس الفاتورة اتسجلت للأسرة دي في آخر 7 أيام. لو دي دفعة منفصلة فعلًا (زي قسط تاني)، أكّد وسجّلها.';
const PAYMENT_CONFLICTS={'possible duplicate':DUPLICATE_WARNING};
export type Mode='record'|'request';
export const admin=(me:Me)=>me.user.role==='owner'||me.user.role==='admin';
export const readBilling=(me:Me)=>permissionScope(me,'billing.read')==='all';
export const writeBilling=(me:Me)=>permissionScope(me,'billing.recordPayment')==='all';
export const canRecord=(me:Me)=>admin(me)&&readBilling(me)&&writeBilling(me);
// Sales writes are own-scoped here (8e450df); the API re-checks the family scope.
export const canRequest=(me:Me)=>(admin(me)&&writeBilling(me))||(me.user.role==='sales'&&permissionScope(me,'billing.recordPayment')==='own');
export const canDecide=(me:Me)=>canRecord(me);
export const canReasons=(me:Me)=>canDecide(me)&&can(me,'settings.manage');
export const validId=(v:unknown):v is string=>typeof v==='string'&&/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(v);
/** 0140 (بند حاجز، رِلي المنسق 11:07 م): الواجهة بتقبل الشكلين — القديم INV-XXXXXXXX (الفواتير 135-157) والجديد INV/YYYY/NNNNN — عشان مفيش لحظة كسر وقت الانتقال. */
export const validInvoiceReference=(v:unknown):v is string=>typeof v==='string'&&/^(INV-[A-Za-z0-9]{8}|INV\/\d{4}\/\d{5})$/.test(v);
/** رقم الدفعة المقروء PAY/YYYY/NNNNN — زي أرقام الفواتير بالظبط. */
// PAY للمدفوعات وRPAY لسجلات المرتجع (التعبئة الرجعية بتنتج الاتنين) — الشاشة بتقبل الصيغتين.
export const validPaymentReference=(v:unknown):v is string=>typeof v==='string'&&/^(PAY|RPAY)\/\d{4}\/\d{5}$/.test(v);
export const validCurrency=(v:unknown):v is Currency=>CURRENCIES.includes(v as Currency);
export const validAmount=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const denied=()=>new HttpError(403,'forbidden');
const malformed=()=>new HttpError(500,'internal');
const invoiceStatuses:readonly string[]=['open','partial','paid','void'],requestStatuses:readonly string[]=['pending','confirmed','rejected'];
// Technical decision, owner unconfirmed: null means unavailable, never zero or an empty successful response.
export interface BillingGaps {
  remaining(invoice:Invoice):number|null;
  method(payment:Payment):string|null;
  historicalAllocations(payment:Payment):readonly RecordedAllocation[]|null;
  salesInvoiceChoices(familyId:string,currency:Currency):readonly {id:string;label:string}[]|null;
}
// remaining comes from the invoice list (server-computed: total minus settled); absent or malformed stays unavailable.
const optionalName=(v:unknown)=>v===undefined||v===null||typeof v==='string';
export const billingGaps:BillingGaps={remaining:i=>typeof i.remaining==='number'&&Number.isSafeInteger(i.remaining)&&i.remaining>=0&&i.remaining<=i.total?i.remaining:null,method:()=>null,historicalAllocations:()=>null,salesInvoiceChoices:()=>null};
// حجم صفحة الفواتير من المصدر الواحد اللي كل القوايم بتقرا منه (src/web/list/page-size.ts):
// 25 صف على الموبايل و80 على الديسكتوب، ونفس الرقم للمسودات — مفيش شاشة بحجمين (ملاحظة QA 5 ديسمبر).
export const BILLING_PAGE_SIZE_DESKTOP=LIST_PAGE_SIZE_DESKTOP, BILLING_PAGE_SIZE_MOBILE=LIST_PAGE_SIZE_MOBILE, BILLING_MOBILE_MAX_WIDTH=LIST_MOBILE_MAX_WIDTH;
export const billingPageSize:()=>number=listPageSize;
function query(cursor?:string,family?:string,status?:RequestStatus|InvoiceStatus,reference?:string,withCount=true,review?:'required',search?:string){
  const q=new URLSearchParams({limit:String(billingPageSize())});if(withCount)q.set('count','1');if(cursor)q.set('cursor',cursor);if(family)q.set('family_id',family);if(status)q.set('status',status);if(reference)q.set('reference',reference);if(review)q.set('review',review);
  // بحث نصي على السيرفر — العدّاد والندّافة بيتحسبوا على نفس الشرط.
  if(search&&search.trim())q.set('q',search.trim());return '?'+q;
}
async function page<T>(path:string,signal:AbortSignal,check:(row:T)=>boolean):Promise<Page<T>>{
  const p=await api<Page<T>>('GET',path,undefined,signal);
  if(!p||!Array.isArray(p.rows)||p.rows.some(r=>!r||!check(r))||(p.next_cursor!==null&&!validId(p.next_cursor)))throw malformed();return p;
}
const facts=(r:{id:string;family_id:string;currency:Currency})=>validId(r.id)&&validId(r.family_id)&&validCurrency(r.currency);
// العدّ الإجمالي بيتبعت للسيرفر مع الصفحة. أثناء النشر المتدرج (واجهة جديدة على API قديم) بنرجع لصفحة من غير إجمالي
// بدل ما الشاشة تبوظ؛ الندّافة بتعرض «من-إلى» بس لحد ما نسخة الـAPI الجديدة تنشر.
let countSupported=true;
async function pageWithTotal<T>(build:(withCount:boolean)=>string,signal:AbortSignal,check:(row:T)=>boolean):Promise<Page<T>>{
  if(!countSupported)return page<T>(build(false),signal,check);
  try{return await page<T>(build(true),signal,check);}
  catch(e){if((e as {status?:number}).status===400){countSupported=false;return page<T>(build(false),signal,check);}throw e;}
}
export async function invoices(me:Me,signal:AbortSignal,cursor?:string,family?:string,status?:InvoiceStatus,reference?:string,review?:'required',search?:string){
  if(!readBilling(me))throw denied();
  return pageWithTotal<Invoice>(withCount=>'/billing/invoices'+query(cursor,family,status,reference,withCount,review,search),signal,r=>facts(r)&&(!status||r.status===status)&&(!reference||r.reference===reference)&&optionalName(r.family_name)&&Number.isSafeInteger(r.total)&&r.total>=0&&invoiceStatuses.includes(r.status)&&typeof r.due_date==='string'&&(!family||r.family_id===family));
}
export type InvoiceDocument={void_reason?:string|null;returned_as_credit?:number|null;reference?:string|null;family_name_state?:string|null;invoice:{id:string;family_id:string;period_start:string;period_end:string;due_date:string;currency:Currency;subtotal:number;discount_total:number;total:number;status:InvoiceStatus};family_name:string|null;paid_amount?:number|null;credit_applied?:number|null;credit_note_reduction?:number|null;remaining?:number|null;lines:{subscription_id:string;amount:number;discount_amount:number;child_name:string|null;package_key:string|null}[]}|{draft:{status:string;invoice_id:string|null;family_id?:string;reference?:string|null}};
/** صورة الفاتورة بتتبني من السجل المخزن على السيرفر (مش من الذاكرة)، فبتشتغل لأي فاتورة قديمة. */
export async function invoiceDocument(me:Me,id:string,signal:AbortSignal):Promise<InvoiceDocument>{
  if(!readBilling(me))throw denied();if(!validId(id))throw malformed();
  const r=await api<InvoiceDocument>('GET','/billing/invoices/'+encodeURIComponent(id)+'/document',undefined,signal);
  if(!r||typeof r!=='object')throw malformed();
  if('draft' in r){if(!r.draft||typeof r.draft.status!=='string'||(r.draft.family_id!==undefined&&!validId(r.draft.family_id)))throw malformed();return r;}
  const i=r.invoice;
  if(!i||i.id!==id||!validId(i.family_id)||!validCurrency(i.currency)||(r.reference!=null&&(typeof r.reference!=='string'||!validInvoiceReference(r.reference)))||!Array.isArray(r.lines)||!r.lines.length||r.lines.some(l=>!l||!Number.isSafeInteger(l.amount)||l.amount<1||!Number.isSafeInteger(l.discount_amount)||l.discount_amount<0||l.discount_amount>l.amount))throw malformed();
  return r;
}
export async function payments(me:Me,signal:AbortSignal,cursor?:string){
  if(!readBilling(me))throw denied();
  return pageWithTotal<Payment>(withCount=>'/billing/payments'+query(cursor,undefined,undefined,undefined,withCount),signal,r=>facts(r)&&optionalName(r.family_name)&&(r.reference==null||validPaymentReference(r.reference))&&validAmount(r.amount)&&['payment','refund'].includes(r.kind)&&typeof r.paid_at==='string');
}
function allocationsMatch(items:unknown,total:number):items is Allocation[]{
  if(!Array.isArray(items)||!items.length||items.length>50)return false;
  let remaining=total;const ids=new Set<string>();
  for(const a of items){if(!a||!validId(a.invoice_id)||!validAmount(a.amount)||ids.has(a.invoice_id)||a.amount>remaining)return false;ids.add(a.invoice_id);remaining-=a.amount;}
  return remaining===0;
}
export async function requests(me:Me,signal:AbortSignal,cursor?:string,status?:RequestStatus,family?:string,mine=false){
  if(mine?!canRequest(me):!admin(me)||!readBilling(me))throw denied();
  // السيرفر بيرفض أي باراميتر غير family_id/status/limit/cursor — فمفيش count هنا (كان بيرجّع 400 field_unknown)
  return page<PaymentRequest>('/billing/payment-requests'+(mine?'/mine':'')+query(cursor,family,status,undefined,false),signal,r=>facts(r)&&validAmount(r.amount)&&requestStatuses.includes(r.status)&&typeof r.created_by==='string'&&typeof r.paid_at==='string'&&(r.confirmed_payment_reference==null||validPaymentReference(r.confirmed_payment_reference))&&allocationsMatch(r.allocations,r.amount)&&(!family||r.family_id===family)&&(!status||r.status===status)&&(!mine||r.created_by==='user:'+me.user.id));
}
export async function reasons(me:Me,signal:AbortSignal){
  if(!canReasons(me))throw denied();
  const p=await api<{rows:Reason[]}>('GET','/billing/rejection-reasons',undefined,signal);
  if(!Array.isArray(p.rows)||p.rows.some(r=>!r||typeof r.code!=='string'||typeof r.label!=='string'||typeof r.active!=='boolean'||typeof r.requires_note!=='boolean'))throw malformed();
  return p.rows.filter(r=>r.active);
}
/** M7: active cash-type accounts (cash, bank, gateway, wallet) a payment can be received into. */
export async function cashAccounts(signal:AbortSignal){
  const p=await api<{accounts:{account_id:string;code:string;number?:string|null;label:string}[]}>('GET','/billing/ledger/cash-accounts',undefined,signal);
  if(!p||!Array.isArray(p.accounts)||p.accounts.some(a=>!a||typeof a.account_id!=='string'||typeof a.label!=='string'))throw malformed();
  return p.accounts;
}
export async function record(me:Me,draft:Draft,signal:AbortSignal):Promise<Receipt>{
  if(!canRecord(me))throw denied();
  const r=await api<Receipt>('POST','/billing/payments',draft,signal,PAYMENT_CONFLICTS);
  if(!r||!validId(r.payment_id)||(r.reference!=null&&!validPaymentReference(r.reference))||r.amount!==draft.amount||r.currency!==draft.currency||!allocationsMatch(r.allocations,draft.amount)||r.allocations.length!==draft.allocations.length||r.allocations.some(a=>!['partial','paid'].includes(a.status)||!draft.allocations.some(b=>b.invoice_id===a.invoice_id&&b.amount===a.amount)))throw malformed();
  return r;
}
export async function submitRequest(me:Me,draft:Draft,signal:AbortSignal):Promise<RequestAck>{
  if(!canRequest(me))throw denied();
  const r=await api<RequestAck>('POST','/billing/payment-requests',draft,signal);
  if(!r||!validId(r.request_id)||!requestStatuses.includes(r.status))throw malformed();return r;
}
export async function decide(me:Me,row:PaymentRequest,decision:'confirm'|'reject',body:{reason_code?:string;reason_note?:string;duplicate_ack?:true},signal:AbortSignal){
  if(!canDecide(me)||row.created_by==='user:'+me.user.id||row.status!=='pending'||(decision==='reject'&&!canReasons(me)))throw denied();
  const r=await api<RequestAck&{confirmed_payment_id:string|null}>('POST','/billing/payment-requests/'+encodeURIComponent(row.id)+'/'+decision,body,signal,PAYMENT_CONFLICTS);
  if(!r||r.request_id!==row.id||r.status!==(decision==='confirm'?'confirmed':'rejected')||(decision==='confirm'?!validId(r.confirmed_payment_id):r.confirmed_payment_id!==null))throw malformed();return r;
}

/** مسودات الفواتير المفتوحة لقايمة الفواتير. مش فواتير: مفيش رقم، وبتتعرض بحالة «مسودة» ومبتدخلش في أي إجمالي. */
export interface DraftRow{id:string;family_id:string;family_name:string|null;due_date:string;currency:Currency;total:number;reference:string|null;returned:boolean;origin_invoice_id:string|null}
export async function invoiceDrafts(me:Me,signal:AbortSignal):Promise<DraftRow[]>{
  if(!canRecord(me))return [];
  const r=await api<{rows?:unknown}>('GET','/billing/invoice-drafts',undefined,signal);
  if(!r||!Array.isArray(r.rows))throw malformed();
  return r.rows.flatMap(v=>{const o=v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;return o&&validId(o.id)&&validId(o.family_id)&&typeof o.due_date==='string'&&validCurrency(o.currency)&&typeof o.total==='number'&&Number.isSafeInteger(o.total)?[{id:o.id as string,family_id:o.family_id as string,family_name:typeof o.family_name==='string'?o.family_name:null,due_date:o.due_date,currency:o.currency as Currency,total:o.total,reference:typeof o.reference==='string'&&validInvoiceReference(o.reference)?o.reference:null,returned:o.returned===true,origin_invoice_id:typeof o.origin_invoice_id==='string'&&validId(o.origin_invoice_id)?o.origin_invoice_id:null}]:[];});
}

export const VOID_REASONS=[['correction','تصحيح'],['duplicate','فاتورة مكررة'],['service_cancelled','إلغاء الخدمة'],['other','سبب تاني']] as const;
export const canVoid=(me:Me)=>me?.user?.role==='owner'&&writeBilling(me);
// الإرجاع لمسودة: مالك أو أمين حسابات — لازم يطابق السيرفر بالظبط (finance-invoice.ts returnToDraft)، وإلا الشاشة بتكذب على المستخدم (قرار المالك، رِلي المنسق 6:42 م).
export const canReturn=(me:Me)=>(me?.user?.role==='owner'||me?.user?.role==='admin')&&writeBilling(me);
/** إلغاء فاتورة صادرة (للمالك فقط). لو عليها دفعات السيرفر بيعكسها الأول لرصيد للأسرة (to_credit) ويحتاج سبب مكتوب. */
export async function voidInvoice(me:Me,id:string,reason:string,reversalReason?:string):Promise<void>{
  if(!canVoid(me)||!validId(id)||!VOID_REASONS.some(r=>r[0]===reason))throw denied();
  await api('POST','/billing/invoices/'+id+'/void',{reason_code:reason,...(reversalReason?{reversal_reason:reversalReason.trim()}:{})},undefined,{'invoice has a linked payment or is unavailable':'الفاتورة اتغيرت أو مش متاحة للإلغاء. حدّث وجرّب تاني.','a payment on this invoice also covers another invoice':'فيه دفعة بتغطي الفاتورة دي وفاتورة تانية. اعكس الدفعة من «المدينون المتأخرون» ← «عكس دفعة» الأول.','مسجل السداد لا يعكسه بنفسه':'مينفعش تلغي الفاتورة دي بنفسك لأنك أنت اللي سجلت دفعتها. لازم مالك تاني يلغيها.','payment must reconcile before reversal':'الدفعة محتاجة مطابقة محاسبية قبل العكس.','payment allocation requires reviewed correction':'الدفعة أو الفاتورة دي مينفعش تتعكس أو تتلغي من هنا: يا مرتبطة برصيد أو إشعار دائن، يا فيها مشكلة مطابقة في الدفاتر، يا الفاتورة مش مُدارة من النظام. راجع «المدينون المتأخرون» ← «عكس دفعة».','invoice has credit applied or a credit note':'مينفعش تلغي الفاتورة أو ترجعها لمسودة، لأن اتطبق عليها رصيد من الأسرة. عكس تطبيق الرصيد مش متاح حاليًا.'});
}
/** إرجاع فاتورة صادرة لمسودة (للمالك أو أمين الحسابات) بسبب عربي مكتوب بيظهر في سجل التغييرات. بيرجع المسودة البديلة — ولو نفس الطلب اتبعت تاني بيرجع نفس المسودة. */
export async function returnToDraft(me:Me,id:string,reason:string):Promise<{invoice_id:string;draft_id:string;replay:boolean}>{
  if(!canReturn(me)||!validId(id))throw denied();
  const r=await api<{invoice_id:string;draft_id:string;replay:boolean}>('POST','/billing/invoices/'+id+'/return-to-draft',{reason});
  if(!r||typeof r!=='object'||typeof r.draft_id!=='string'||!validId(r.draft_id))throw malformed();
  return r;
}

// كشف حساب الأسرة (طلب أحمد 5 ديسمبر 8:30 ص، المجموعة 1): قراءة واحدة لكل حركة الأسرة — الفواتير
// والدفعات والإشعارات الدائنة والمرتجعات والإجماليات لكل عملة لوحدها.
export interface StatementInvoice{id:string;reference:string|null;period_start:string;period_end:string;due_date:string;posted_on:string|null;currency:Currency;total:number;status:string;cash:number;credit:number;allocated:number;remaining:number}
export interface StatementPayment{id:string;reference:string|null;paid_at:string;amount:number;currency:Currency;kind:string;reversed:boolean}
export interface StatementCreditNote{id:string;reference:string|null;invoice_reference:string|null;created_at:string;amount:number;currency:Currency;status:string;debt_reduction:number;credit_amount:number}
export interface StatementRefund{id:string;payment_reference:string|null;created_at:string;amount:number;currency:Currency;reason_code:string}
export interface StatementReversal{id:string;payment_reference:string|null;created_at:string;amount:number;currency:Currency;mode:string;reason_code:string;reversal_reason:string|null}
export interface StatementTotal{currency:Currency;invoiced:number;paid:number;credited:number;remaining:number;refunds:number;reversals:number;over_allocated:number}
// سطر استثناء: بيانات متناقضة بتتعرض بدل ما تتقصّ (السالب في المتبقي مش بيتشال).
export interface StatementException{code:'over_allocated_invoice';invoice_id:string;reference:string|null;amount:number;currency:Currency}
export interface FamilyStatement{family:{id:string;name:string|null;state:string};exceptions?:StatementException[];invoices:StatementInvoice[];payments:StatementPayment[];credit_notes:StatementCreditNote[];refunds:StatementRefund[];reversals:StatementReversal[];totals:StatementTotal[];truncated:boolean}
export async function familyStatement(me:Me,familyId:string,signal:AbortSignal):Promise<FamilyStatement>{
  if(!readBilling(me))throw denied();if(!validId(familyId))throw malformed();
  const r=await api<FamilyStatement>('GET','/billing/families/'+encodeURIComponent(familyId)+'/statement',undefined,signal);
  if(!r||typeof r!=='object'||!r.family||r.family.id!==familyId||!Array.isArray(r.invoices)||!Array.isArray(r.payments)||!Array.isArray(r.credit_notes)||!Array.isArray(r.refunds)||!Array.isArray(r.reversals)||!Array.isArray(r.totals))throw malformed();
  return r;
}
