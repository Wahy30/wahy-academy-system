// Proposed payroll HTTP contract; no route is registered by this UI.
import type { Currency } from '../../../contracts/types';
import { api,HttpError,RequestError,type Me } from '../../../web/api';
import { canOpenPage,permissionScope } from '../../../web/access';
import { cairoToday,isIsoDate } from '../../../shared/time';
import { validId,validCurrency,validAmount } from './client';
import { parseMinor } from './money';
import { getMyTeacher } from '../../teachers/ui/client';
export interface PayrollFacts {teacher_id:string;category_code:string;period_start:string;period_end:string;amount:number;currency:Currency}
export type PayrollStatus='draft'|'confirmed'|'cancelled'|'voided';
export interface PayrollRow extends PayrollFacts {payroll_id:string;version:number;status:PayrollStatus;posting_date:string|null;paid_amount:number|null;outstanding:number|null;category_label:string|null}
export type ConfirmBlock={kind:'closed_period'}|{kind:'overlap';period_start:string;period_end:string};
export interface PayrollDetail {row:PayrollRow;confirmation_block:ConfirmBlock|null}
export interface PayrollCategory {code:string;label:string;number?:string|null}
export interface PayrollPage {rows:PayrollRow[];next_cursor:string|null;teacher_name?:string}
export interface PayrollAck {payroll_id:string;version:number}
export interface PayrollDraftInput {teacher_id:string;category_code:string;period_start:string;period_end:string;amount:string;currency:string}
export const cancelReasons=[['correction','تصحيح البيانات'],['duplicate','تسجيل مكرر'],['incorrect_calculation','حساب مش صحيح'],['retired_category','تصنيف مش متاح']] as const;
export type CancelReason=typeof cancelReasons[number][0];
export const canReadPayroll=(me:Me)=>['owner','admin'].includes(me.user.role)&&permissionScope(me,'payroll.read')==='all';
// Keep the navigation and all write calls on the same grant/role boundary. Active actor is checked by the backend.
export const canManagePayroll=(me:Me)=>canOpenPage(me,'payroll');
export const canReadOwnPayroll=(me:Me)=>me.user.role==='teacher'&&permissionScope(me,'payroll.read')==='own';
const denied=()=>new HttpError(403,'forbidden'),bad=()=>new HttpError(500,'internal'),invalid=()=>new HttpError(400,'validation'),conflict=()=>new HttpError(409,'conflict');
export class NoLinkedTeacher extends Error { constructor(){super('لا يوجد ملف مدرس نشط مرتبط بحسابك');} }
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const code=(v:unknown):v is string=>typeof v==='string'&&/^[a-z0-9_]{1,64}$/.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const nonnegative=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&!Object.is(v,-0);
const label=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=120;
export const validPayrollPeriod=(a:unknown,b:unknown):boolean=>isIsoDate(a)&&isIsoDate(b)&&a<b;
export const PAYROLL_PERIOD_ERROR='تاريخ نهاية الفترة لازم يكون بعد تاريخ البداية، ولا يجوز تساوي التاريخين.';
const statuses:readonly string[]=['draft','confirmed','cancelled','voided'];
export function factsValid(v:PayrollFacts,today=cairoToday(new Date())){return validId(v.teacher_id)&&code(v.category_code)&&validPayrollPeriod(v.period_start,v.period_end)&&v.period_end<=today&&validAmount(v.amount)&&validCurrency(v.currency);}
export function parsePayrollInput(d:PayrollDraftInput,today=cairoToday(new Date())):PayrollFacts|null{
  const amount=parseMinor(d.amount);if(amount===null||!validCurrency(d.currency))return null;
  const f:PayrollFacts={teacher_id:d.teacher_id,category_code:d.category_code,period_start:d.period_start,period_end:d.period_end,amount,currency:d.currency};return factsValid(f,today)?f:null;
}
export function samePayrollFacts(a:PayrollFacts,b:PayrollFacts){return a.teacher_id===b.teacher_id&&a.category_code===b.category_code&&a.period_start===b.period_start&&a.period_end===b.period_end&&a.amount===b.amount&&a.currency===b.currency;}
export function draftAttempt(f:PayrollFacts,previous:{payroll:PayrollFacts;idempotency_key:string}|null,makeKey=()=>crypto.randomUUID()){
  return {payroll:f,idempotency_key:previous&&samePayrollFacts(previous.payroll,f)?previous.idempotency_key:makeKey()};
}
function row(v:unknown):PayrollRow{
  if(!object(v)||!validId(v.payroll_id)||!validId(v.teacher_id)||!code(v.category_code)||!validCurrency(v.currency)||!validAmount(v.amount)||!version(v.version)||!isIsoDate(v.period_start)||!isIsoDate(v.period_end)||v.period_start>v.period_end||typeof v.status!=='string'||!statuses.includes(v.status)||!(v.posting_date===null||isIsoDate(v.posting_date)))throw bad();
  const paid=v.paid_amount===null||v.paid_amount===undefined?null:v.paid_amount,remaining=v.outstanding===null||v.outstanding===undefined?null:v.outstanding;
  if(paid!==null&&(!nonnegative(paid)||paid>v.amount)||remaining!==null&&(!nonnegative(remaining)||remaining>v.amount))throw bad();
  if(v.status==='confirmed'&&paid!==null&&remaining!==null&&remaining!==v.amount-paid)throw bad();
  if(v.status!=='confirmed'&&(paid!==null&&paid!==0||remaining!==null&&remaining!==0))throw bad();
  if((v.status==='confirmed'||v.status==='voided')!==(v.posting_date!==null))throw bad();
  return {payroll_id:v.payroll_id,teacher_id:v.teacher_id,category_code:v.category_code,category_label:label(v.category_label)?v.category_label:null,period_start:v.period_start,period_end:v.period_end,amount:v.amount,currency:v.currency,version:v.version,status:v.status as PayrollStatus,posting_date:v.posting_date,paid_amount:paid,outstanding:remaining};
}
export const PAYROLL_CONFLICTS:Readonly<Record<string,string>>={"payroll replay differs":"تختلف بيانات إعادة الطلب عن الطلب الأصلي. راجع السجل المحاسبي قبل إنشاء طلب آخر.","payroll draft changed":"تغيرت بيانات المسودة. أعد تحميل البيانات قبل المحاولة.","payroll period locked; explicit deferral required":"الفترة المحاسبية مقفولة. مينفعش تعتمد الاستحقاق والترحيل المؤجل مش متاح. كلّم المالك لو لازم تعتمده.","payroll period overlaps confirmed document":"الفترة متداخلة مع استحقاق معتمد لنفس المدرس. راجع الفترة قبل الاعتماد.","correction ledger source disabled":"الترحيل لدفتر الحسابات مقفول لنوع العملية دي، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات».","payroll_accrual ledger source disabled":"مصدر «استحقاق المرتبات» مقفول في دفتر الحسابات، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات».","payroll_payment ledger source disabled":"مصدر «دفع المرتبات» مقفول في دفتر الحسابات، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات».","journal_reversal ledger source disabled":"مصدر «عكس القيود» مقفول في دفتر الحسابات، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات»."};
export const PAYROLL_RECORD_CONFLICT='معرفتش أكمّل العملية بسبب تعارض في السجل. حمّل البيانات تاني وحاول.';
async function write(method:string,path:string,body:unknown,signal:AbortSignal):Promise<unknown>{
  try{return await api<unknown>(method,path,body,signal,PAYROLL_CONFLICTS);}catch(e){if(e instanceof HttpError&&e.status===403)throw denied();if(e instanceof HttpError&&e.status===404)throw new HttpError(404,'not_found');if(e instanceof HttpError&&e.status===409)throw new HttpError(409,'conflict',undefined,e.safeConflictMessage??PAYROLL_RECORD_CONFLICT);throw e;}
}
const path=(id:string)=>'/billing/payroll/'+encodeURIComponent(id);
function page(v:unknown):PayrollPage{
  if(!object(v)||!Array.isArray(v.rows)||v.rows.length>100||!(v.next_cursor===null||validId(v.next_cursor)))throw bad();
  const rows=v.rows.map(row);if(new Set(rows.map(r=>r.payroll_id)).size!==rows.length)throw bad();return {rows,next_cursor:v.next_cursor};
}
const query=(cursor?:string)=>{if(cursor&&!validId(cursor))throw invalid();const q=new URLSearchParams({limit:'25'});if(cursor)q.set('cursor',cursor);return '?'+q;};
export async function listPayroll(me:Me,signal:AbortSignal,cursor?:string){if(!canReadPayroll(me))throw denied();return page(await api<unknown>('GET','/billing/payroll'+query(cursor),undefined,signal));}
export async function listOwnPayroll(me:Me,signal:AbortSignal,cursor?:string){
  if(!canReadOwnPayroll(me))throw denied();
  // Resolve the linked teacher through the existing authenticated own-profile route, never a caller-supplied ID.
  const profile=await getMyTeacher(me,signal).catch(e=>{if(e instanceof HttpError&&e.status===404)throw new NoLinkedTeacher();throw e;});
  const p=page(await api<unknown>('GET','/billing/payroll/mine'+query(cursor),undefined,signal));
  if(p.rows.some(r=>r.teacher_id!==profile.teacher.id||!['confirmed','voided'].includes(r.status)))throw new HttpError(404,'not_found');
  return {...p,teacher_name:profile.teacher.name};
}
export async function payrollDetail(me:Me,id:string,signal:AbortSignal):Promise<PayrollDetail>{
  if(!canReadPayroll(me))throw denied();if(!validId(id))throw invalid();
  const v=await api<unknown>('GET',path(id),undefined,signal);if(!object(v))throw bad();
  const r=row(v.row);if(r.payroll_id!==id)throw bad();
  const b=v.confirmation_block;
  if(b===null)return {row:r,confirmation_block:null};
  if(r.status!=='draft'||!object(b))throw bad();
  if(b.kind==='closed_period')return {row:r,confirmation_block:{kind:'closed_period'}};
  if(b.kind==='overlap'&&isIsoDate(b.period_start)&&isIsoDate(b.period_end)&&b.period_start<=b.period_end&&b.period_start<=r.period_end&&b.period_end>=r.period_start)return {row:r,confirmation_block:{kind:'overlap',period_start:b.period_start,period_end:b.period_end}};
  throw bad();
}
export async function payrollCategories(me:Me,signal:AbortSignal):Promise<PayrollCategory[]>{
  if(!canManagePayroll(me))throw denied();const v=await api<unknown>('GET','/billing/payroll/categories',undefined,signal);
  if(!object(v)||!Array.isArray(v.rows)||v.rows.length>500)throw bad();
  const rows=v.rows.map((c:unknown)=>{if(!object(c)||!code(c.code)||!label(c.label))throw bad();return {code:c.code,label:c.label,number:typeof c.number==='string'?c.number:null};});if(new Set(rows.map(c=>c.code)).size!==rows.length)throw bad();return rows;
}
function ack(v:unknown,id?:string,expected?:number):PayrollAck{
  if(!object(v)||!validId(v.payroll_id)||!version(v.version)||id!==undefined&&v.payroll_id!==id||expected!==undefined&&v.version!==expected)throw bad();
  return {payroll_id:v.payroll_id,version:v.version};
}
export async function createPayrollDraft(me:Me,input:{payroll:PayrollFacts;idempotency_key:string},signal:AbortSignal){
  if(!canManagePayroll(me))throw denied();if(!factsValid(input.payroll)||!(typeof input.idempotency_key==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.idempotency_key)))throw invalid();
  return ack(await write('POST','/billing/payroll',input,signal),undefined,1);
}
export async function revisePayrollDraft(me:Me,r:PayrollRow,f:PayrollFacts,signal:AbortSignal){
  if(!canManagePayroll(me))throw denied();if(r.status!=='draft'||!validId(r.payroll_id)||!version(r.version)||!factsValid(f))throw invalid();
  return ack(await write('PATCH',path(r.payroll_id),{payroll_id:r.payroll_id,expected_version:r.version,payroll:f},signal),r.payroll_id,r.version+(samePayrollFacts(r,f)?0:1));
}
export async function confirmPayrollDraft(me:Me,d:PayrollDetail,signal:AbortSignal){
  if(!canManagePayroll(me))throw denied();const r=d.row;if(r.status!=='draft'||!validId(r.payroll_id)||!version(r.version))throw invalid();
  if(!validPayrollPeriod(r.period_start,r.period_end))throw invalid();
  if(d.confirmation_block!==null||isIsoDate(r.period_end)&&r.period_end>cairoToday(new Date()))throw conflict();
  if(!factsValid(r))throw invalid();
  const v=await write('POST',path(r.payroll_id)+'/confirm',{payroll_id:r.payroll_id,expected_version:r.version,deferral_reason:null},signal);
  const a=ack(v,r.payroll_id,r.version+1);if(!object(v)||!validId(v.journal_id))throw bad();return {...a,journal_id:v.journal_id};
}
export async function cancelPayrollDraft(me:Me,r:PayrollRow,reason:CancelReason,signal:AbortSignal){
  if(!canManagePayroll(me))throw denied();if(r.status!=='draft'||!validId(r.payroll_id)||!version(r.version)||!cancelReasons.some(([key])=>key===reason))throw invalid();
  return ack(await write('POST',path(r.payroll_id)+'/cancel',{payroll_id:r.payroll_id,expected_version:r.version,reason_code:reason},signal),r.payroll_id,r.version+1);
}
/** Slice D: one manual salary payment against a confirmed payroll document (amount in minor units, Cairo date, never future). */
export function parsePaymentAmount(text:string):number|null{
  const s=text.trim().replace(/[٠-٩]/g,d=>String(d.charCodeAt(0)-0x660)).replace('٫','.');
  if(!/^\d{1,9}(\.\d{1,2})?$/.test(s))return null;const [w='0',f='']=s.split('.');const n=Number(w)*100+Number(f.padEnd(2,'0'));return n>0?n:null;
}
export async function recordPayrollPaymentDraft(me:Me,r:PayrollRow,amount:number,paymentDate:string,key:string,signal:AbortSignal){
  if(!canManagePayroll(me))throw denied();
  if(r.status!=='confirmed'||!validId(r.payroll_id)||r.outstanding===null||!Number.isSafeInteger(amount)||amount<=0||amount>r.outstanding||!isIsoDate(paymentDate)||paymentDate>cairoToday(new Date())||(r.posting_date!==null&&paymentDate<r.posting_date))throw invalid();
  const v=await write('POST',path(r.payroll_id)+'/payments',{payroll_id:r.payroll_id,currency:r.currency,amount,payment_date:paymentDate,idempotency_key:key},signal);
  if(!object(v)||!validId(v.payroll_payment_id))throw bad();return {payroll_payment_id:v.payroll_payment_id as string};
}
export function unavailable(e:unknown){return e instanceof RequestError||e instanceof HttpError&&[403,404].includes(e.status);}
