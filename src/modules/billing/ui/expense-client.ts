// Proposed API only. The UI branch has no expense/ad-spend routes or ledger implementation.
import { type Currency } from '../../../contracts/types';
import { isIsoDate } from '../../../shared/time';
import { api,HttpError,RequestError,errorText,type Me } from '../../../web/api';
import { expenseUiGrant,manualAdUiGrant } from '../../../web/access';
import { todayInCairo } from '../../../web/format';
import { validId,validCurrency,validAmount } from './client';
import { parseMinor } from './money';
export const expenseGrant=expenseUiGrant,adGrant=manualAdUiGrant;
// Browser-safe mirrors of accounting-review-11 expense-labels.ts and accounting-reasons.ts; codes, not free text.
export const payees={software_provider:'مزود برامج',advertising_platform:'منصة إعلانية',marketing_provider:'مزود تسويق',training_provider:'مزود تدريب',telecom_provider:'مزود اتصالات',financial_provider:'مزود خدمات مالية',government_entity:'جهة حكومية',operational_supplier:'مورد تشغيل',charity_organization:'جهة خيرية'};
export const descriptions={software_subscription:'اشتراك برنامج',hosting_service:'استضافة',advertising_cost:'تكلفة إعلان',content_production:'إنتاج محتوى',design_service:'خدمة تصميم',training_cost:'تدريب',communication_cost:'اتصالات',transaction_fees:'رسوم معاملات',tax_payment:'ضريبة',equipment_purchase:'شراء معدات',operational_service:'خدمة تشغيل',charitable_expense:'مصروف خيري'};
export const cancelReasons={correction:'تصحيح',duplicate:'تكرار',expense_cancelled:'إلغاء المصروف',retired_category:'تصنيف مش نشط'};
export const adReasons={correction:'تصحيح',recording_error:'خطأ في التسجيل',platform_credit:'رصيد من المنصة'};
export const optionLabel=(options:Record<string,string>,key:string)=>Object.hasOwn(options,key)?options[key]!: 'غير متاح';
const has=(options:object,key:unknown):key is string=>typeof key==='string'&&Object.hasOwn(options,key);
const code=(v:unknown):v is string=>typeof v==='string'&&/^[a-z0-9_]{1,64}$/.test(v);
const label=(v:unknown):v is string=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=120&&!/[\x00-\x1f\x7f]/.test(v);
const version=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
export const validDay=(v:unknown,now=new Date()):v is string=>isIsoDate(v)&&v<=todayInCairo(now);
export function parseSpendMinor(input:string,kind:'base'|'adjustment'):number|null {
 const s=input.trim().replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-0x660)).replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-0x6f0)).replace('٫','.').replace('−','-');
 if(!/^-?\d{1,16}(?:\.\d{1,2})?$/.test(s)||kind==='base'&&s.startsWith('-'))return null;
 if(/^0+(?:\.0{1,2})?$/.test(s))return kind==='base'?0:null;
 const n=parseMinor(s.startsWith('-')?s.slice(1):s);return n===null?null:s.startsWith('-')?-n:n;
}
export const minorInput=(n:number)=>{const x=BigInt(n);return String(x/100n)+'.'+String(x%100n).padStart(2,'0');};
export interface Category{code:string;label:string;number?:string|null}
export interface Account{id:string;label:string;currency:Currency;sync_start_date:string|null}
export interface ExpenseFacts{category_code:string;currency:Currency;amount:number;expense_date:string;payee_label:string;description:string;receipt_ref:'internal_receipt'|null}
export interface ManualSpend{account_id:string;day:string;campaign_key:'account';currency:Currency;amount:number;kind:'base'|'adjustment';reason_code:string|null;idempotency_key:string}
export interface ExpenseAck{expense_id:string;version:number}
export interface ExpenseView{expense_id:string;version:number;status:'draft'|'confirmed'|'cancelled'|'voided';category_code:string;currency:Currency;amount:number;expense_date:string;payee_label:string;description:string;receipt_ref:string|null;journal_id:string|null;posting_date:string|null;payment_status:'paid'|'partial'|'unpaid'|'not_payable'|null;paid_amount:number|null;outstanding:number|null}
export type Intent={kind:'create';facts:ExpenseFacts;key:string}|{kind:'revise';facts:ExpenseFacts;id:string;version:number}|{kind:'confirm';row:ExpenseView}|{kind:'cancel';row:ExpenseView;reason:string}|{kind:'ad';spend:ManualSpend};
export type WriteResult={kind:'expense';ack:ExpenseAck;terminal:boolean}|{kind:'ad';entry_id:string};
export type Loaded<T>={kind:'ready';value:T}|{kind:'unavailable'|'error';message:string};
const denied=()=>new HttpError(403,'forbidden'),invalid=()=>new HttpError(400,'validation'),malformed=()=>new HttpError(500,'internal');
function object(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))throw malformed();return v as Record<string,unknown>;}
export const EXPENSE_CONFLICTS:Readonly<Record<string,string>>={"expense replay differs":"تختلف بيانات إعادة الطلب عن الطلب الأصلي. راجع السجل المحاسبي قبل إنشاء طلب آخر.","expense draft changed":"تغيرت بيانات المسودة. أعد تحميل البيانات قبل المحاولة.","expense period locked; explicit deferral required":"الفترة المحاسبية مقفولة. مينفعش ترحّل المصروف ومفيش تأجيل تلقائي. كلّم المالك لو لازم تسجّله.","ad spend period locked":"الفترة المحاسبية مقفولة. مينفعش تسجّل الصرف الإعلاني لليوم ده. كلّم المالك لو لازم تسجّله.","manual spend replay differs":"تختلف بيانات إعادة الطلب عن الطلب الأصلي. راجع سجل الصرف الإعلاني.","manual base not permitted":"اليوم ده داخل فترة المزامنة التلقائية من ميتا للحساب، فالصرف بييجي منها بس ومينفعش يتسجّل يدوي.","manual base already recorded for this day: use an adjustment":"في صرف أساسي متسجل قبل كده لنفس الحساب واليوم والحملة، والأساسي بيتسجل مرة واحدة بس. لو الرقم محتاج تعديل سجّل «تسوية» بالفرق مع السبب.","ad spend changed; retry exact request":"سجل الصرف اتغيّر أثناء الحفظ. حدّث الصفحة وراجع الأرقام الأول؛ لو في صرف أساسي اتسجل خلاص سجّل «تسوية» بالفرق بدل ما تعيد الأساسي.","adjustment requires existing base":"التسوية تحتاج سجل صرف أساسيًا مؤهلًا. راجع السجل.","correction ledger source disabled":"الترحيل لدفتر الحسابات مقفول لنوع العملية دي، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات».","expense ledger source disabled":"مصدر «المصروفات» مقفول في دفتر الحسابات، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات».","expense_payment ledger source disabled":"مصدر «دفع المصروفات» مقفول في دفتر الحسابات، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات».","journal_reversal ledger source disabled":"مصدر «عكس القيود» مقفول في دفتر الحسابات، فمفيش حاجة اتسجلت. المالك يقدر يشغّله من «إعدادات الحسابات» ← «مصادر دفتر الحسابات»."};
export const EXPENSE_RECORD_CONFLICT='معرفتش أكمّل العملية بسبب تعارض في السجل. حمّل البيانات تاني وحاول.';
async function call(method:string,path:string,body:unknown,signal:AbortSignal):Promise<unknown>{
 try{return await api<unknown>(method,path,body,signal,EXPENSE_CONFLICTS);}catch(e){if(e instanceof HttpError){if(e.status===403)throw new HttpError(403,'forbidden');if(e.status===404)throw new HttpError(404,'not_found');if(e.status===400)throw invalid();if(e.status===409)throw new HttpError(409,'conflict',undefined,e.safeConflictMessage??EXPENSE_RECORD_CONFLICT);}throw e;}
}
export async function load<T>(fn:()=>Promise<T>):Promise<Loaded<T>>{try{return {kind:'ready',value:await fn()};}catch(e){return e instanceof RequestError||e instanceof HttpError&&(e.status===403||e.status===404)?{kind:'unavailable',message:'الخدمة غير متاحة حاليًا. مفيش بيانات مؤكدة وصلت من النظام لسه.'}:{kind:'error',message:errorText(e)};}}
function rows<T>(raw:unknown,decode:(v:unknown)=>T,key:(v:T)=>string):T[]{if(!Array.isArray(raw)||raw.length>500)throw malformed();const all=raw.map(decode);if(new Set(all.map(key)).size!==all.length)throw malformed();return all;}
export async function categories(me:Me,s:AbortSignal){if(!expenseGrant(me))throw denied();const p=object(await call('GET','/billing/expense-categories',undefined,s));if(p.can_manage!==true)throw denied();
 return rows<Category>(p.rows,v=>{const x=object(v);if(!code(x.code)||!label(x.label))throw malformed();return {code:x.code,label:x.label,number:typeof x.number==='string'?x.number:null};},v=>v.code);
}
export async function accounts(me:Me,s:AbortSignal){if(!adGrant(me))throw denied();const p=object(await call('GET','/billing/ad-spend/accounts',undefined,s));if(p.can_enter_manual!==true)throw denied();
 return rows<Account>(p.rows,v=>{const x=object(v);if(!validId(x.id)||!label(x.label)||!validCurrency(x.currency)||!(x.sync_start_date===null||isIsoDate(x.sync_start_date)))throw malformed();return {id:x.id,label:x.label,currency:x.currency,sync_start_date:x.sync_start_date};},v=>v.id);
}
export interface DraftRow{expense_id:string;version:number;category_code:string;currency:Currency;amount:number;expense_date:string;payee_label:string;description:string}
const draftKeys=['expense_id','version','category_code','currency','amount','expense_date','payee_label','description'] as const;
/** 02n: قائمة المسودات المحفوظة (مسودات بس، حد 100). كل صف بيتفك بشكل صارم، وأي شكل غريب = رد معطوب. */
export async function drafts(me:Me,s:AbortSignal){
 if(!expenseGrant(me))throw denied();
 const p=object(await call('GET','/billing/expenses',undefined,s));
 if(typeof p.truncated!=='boolean'||!Array.isArray(p.rows)||p.rows.length>100)throw malformed();
 const list=p.rows.map((v):DraftRow=>{const x=object(v);
  if(!exactKeys(x,draftKeys)||!validId(x.expense_id)||!version(x.version)||!code(x.category_code)||!validCurrency(x.currency)||!validAmount(x.amount)||!isIsoDate(x.expense_date)||!has(payees,x.payee_label)||!has(descriptions,x.description))throw malformed();
  return {expense_id:x.expense_id,version:x.version,category_code:x.category_code,currency:x.currency,amount:x.amount,expense_date:x.expense_date,payee_label:x.payee_label,description:x.description};});
 if(new Set(list.map(r=>r.expense_id)).size!==list.length)throw malformed();
 return {rows:list,truncated:p.truncated};
}
const exactKeys=(v:unknown,keys:readonly string[])=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const factKeys=['category_code','currency','amount','expense_date','payee_label','description','receipt_ref'] as const;
const spendKeys=['account_id','day','campaign_key','currency','amount','kind','reason_code','idempotency_key'] as const;
export function validFacts(f:ExpenseFacts){return exactKeys(f,factKeys)&&code(f.category_code)&&validCurrency(f.currency)&&validAmount(f.amount)&&validDay(f.expense_date)&&has(payees,f.payee_label)&&has(descriptions,f.description)&&(f.receipt_ref===null||f.receipt_ref==='internal_receipt');}
function validSpend(v:ManualSpend){return exactKeys(v,spendKeys)&&validId(v.account_id)&&validDay(v.day)&&v.campaign_key==='account'&&validCurrency(v.currency)&&Number.isSafeInteger(v.amount)&&!Object.is(v.amount,-0)&&uuid(v.idempotency_key)&&(v.kind==='base'?v.amount>=0&&v.reason_code===null:v.kind==='adjustment'&&v.amount!==0&&has(adReasons,v.reason_code));}
const pathFor=(id:string)=>'/billing/expenses/'+encodeURIComponent(id);
function ack(raw:unknown,id?:string,previous?:number,allowUnchanged=false):ExpenseAck{const x=object(raw);if(!validId(x.expense_id)||id!==undefined&&x.expense_id!==id||!version(x.version)||(previous===undefined?x.version!==1:x.version!==previous+1&&(!allowUnchanged||x.version!==previous)))throw malformed();return {expense_id:x.expense_id,version:x.version};}
const nullableMinor=(v:unknown):number|null=>{if(v===null||v===undefined)return null;if(typeof v!=='number'||!Number.isSafeInteger(v)||v<0||Object.is(v,-0))throw malformed();return v;};
export async function readExpense(me:Me,id:string,minVersion:number,s:AbortSignal):Promise<ExpenseView>{
 if(!expenseGrant(me))throw denied();if(!validId(id)||!version(minVersion))throw invalid();const data=object(await call('GET',pathFor(id),undefined,s)),e=object(data.expense);
 const status=e.status;if(status!=='draft'&&status!=='confirmed'&&status!=='cancelled'&&status!=='voided')throw malformed();
 if(e.expense_id!==id||!version(e.version)||e.version<minVersion||!code(e.category_code)||!validCurrency(e.currency)||!validAmount(e.amount)||!isIsoDate(e.expense_date)||typeof e.payee_label!=='string'||typeof e.description!=='string'||!(e.receipt_ref===null||e.receipt_ref==='receipt_'+id)||!(e.journal_id===null||validId(e.journal_id))||!(e.posting_date===null||isIsoDate(e.posting_date)))throw malformed();
 if((status==='confirmed'||status==='voided')?e.journal_id===null||e.posting_date===null:e.journal_id!==null||e.posting_date!==null)throw malformed();
 const payment=data.payment_status??null,paid=nullableMinor(data.paid_amount),outstanding=nullableMinor(data.outstanding);
 if(payment!==null&&payment!=='paid'&&payment!=='partial'&&payment!=='unpaid'&&payment!=='not_payable')throw malformed();
 if((payment==='paid'||payment==='partial'||payment==='unpaid')&&status!=='confirmed'||payment==='paid'&&(paid!==e.amount||outstanding!==0)||paid!==null&&paid>e.amount||outstanding!==null&&outstanding>e.amount||status==='confirmed'&&paid!==null&&outstanding!==null&&paid!==e.amount-outstanding)throw malformed();
 return {expense_id:id,version:e.version,status,category_code:e.category_code,currency:e.currency,amount:e.amount,expense_date:e.expense_date,payee_label:e.payee_label,description:e.description,receipt_ref:e.receipt_ref,journal_id:e.journal_id,posting_date:e.posting_date,payment_status:payment,paid_amount:paid,outstanding};
}
export async function execute(me:Me,intent:Intent,s:AbortSignal):Promise<WriteResult>{
 if(intent.kind==='ad'){if(!adGrant(me))throw denied();if(!validSpend(intent.spend))throw invalid();const x=object(await call('POST','/billing/ad-spend/manual',intent.spend,s));if(!validId(x.entry_id))throw malformed();return {kind:'ad',entry_id:x.entry_id};}
 if(!expenseGrant(me))throw denied();
 if(intent.kind==='create'){if(!validFacts(intent.facts)||!uuid(intent.key))throw invalid();return {kind:'expense',ack:ack(await call('POST','/billing/expenses',{expense:intent.facts,idempotency_key:intent.key},s)),terminal:false};}
 if(intent.kind==='revise'){if(!validId(intent.id)||!version(intent.version)||!validFacts(intent.facts))throw invalid();return {kind:'expense',ack:ack(await call('PATCH',pathFor(intent.id),{expense_id:intent.id,expected_version:intent.version,expense:intent.facts},s),intent.id,intent.version,true),terminal:false};}
 const row=intent.row;if(row.status!=='draft'||!validId(row.expense_id)||!version(row.version))throw invalid();
 const body={expense_id:row.expense_id,expected_version:row.version},path=pathFor(row.expense_id);
 if(intent.kind==='cancel'){if(!has(cancelReasons,intent.reason))throw invalid();return {kind:'expense',ack:ack(await call('POST',path+'/cancel',{...body,reason_code:intent.reason},s),row.expense_id,row.version),terminal:true};}
 if(!validDay(row.expense_date))throw invalid();
 const raw=object(await call('POST',path+'/confirm',{...body,deferral_reason:null},s));if(!validId(raw.journal_id))throw malformed();return {kind:'expense',ack:ack(raw,row.expense_id,row.version),terminal:true};
}

// Mounted-screen replay guard, not a substitute for server-side idempotency/actor verification.
// Separate namespaces mirror correctionKey('expense', ...) and correctionKey('ad_manual', ...).
export function createExpenseWriter(me:Me){
 const actor=me.user.id,role=me.user.role,attempts=new Map<string,string>();
 return async (current:Me,intent:Intent,s:AbortSignal):Promise<WriteResult>=>{
  if(current.user.id!==actor||current.user.role!==role||!(intent.kind==='ad'?adGrant(current):expenseGrant(current)))throw denied();
  if(intent.kind==='create'||intent.kind==='ad'){
   const key=intent.kind==='create'?intent.key:intent.spend.idempotency_key;
   if(!uuid(key)||(intent.kind==='create'?!validFacts(intent.facts):!validSpend(intent.spend)))throw invalid();
   const namespace=intent.kind==='create'?'expense:':'ad_manual:',slot=namespace+key.toLowerCase();
   const signature=JSON.stringify([actor,role,intent.kind==='create'?factKeys.map(k=>intent.facts[k]):spendKeys.filter(k=>k!=='idempotency_key').map(k=>intent.spend[k])]);
   const previous=attempts.get(slot);if(previous!==undefined&&previous!==signature)throw new HttpError(409,'conflict');
   attempts.set(slot,signature);
  }
  return execute(current,intent,s);
 };
}
