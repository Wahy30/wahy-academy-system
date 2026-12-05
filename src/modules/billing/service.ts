// Partial Task 9 — Billing Slice 1 (A), UNREVIEWED. No invoice issuing, refunds or automatic charging.
import { ApiError, type Authorization } from '../../contracts/api';
import type { Tx } from '../../contracts/module';
import { ulid } from '../../shared/ulid';
import { cairoToday } from '../../shared/time';
import { readConfig } from '../../config/read';
import { familyNameStates } from '../families/queries';
import { PAYMENT_WITHOUT_JOURNAL_WARNING } from './payment-journal-alert';
import { ASSERT_INVOICE, LIVE_FAMILY_SQL, byKey, countRows, futureInvoiceTotals, invoiceRows, invoiceSettlement, listRows, paymentView, type AllocationView, type PaymentView } from './queries';
import { allocationLimit, checkAllocationLimit, conflict, invalid, isId, MAX_PAGE_SIZE, normalize, sha256, type PaymentInput } from './validation';
import { sourceEnabled,stageNewPaymentLedger } from './ledger-legacy';
import { ledgerAuth,guardActor,ledgerConflict } from './ledger-common';
import { guardPossibleDuplicate } from './duplicates';
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
export interface Ctx{db:D1Database;tx:Tx;auth:Authorization;now:Date;appEnv?:unknown}
export function requireScope(auth:Authorization,permission:'billing.read'|'billing.recordPayment'){
  if(auth.permission!==permission||auth.scope!=='all')throw new ApiError('forbidden','billing scope is not supported','not_permitted');
}
async function replay(db:D1Database,key:string,fingerprint:string,v:PaymentInput):Promise<PaymentView|null>{
  const p=await byKey(db,key);if(!p)return null;
  if(p.deleted_at!==null||p.request_hash!==fingerprint)return conflict('idempotency key already used for a different payment','record_changed');
  const saved=await paymentView(db,p),requested=new Map(v.allocations.map(a=>[a.invoice_id,a.amount]));
  if(saved.amount!==v.amount||saved.currency!==v.currency||saved.allocations.length!==v.allocations.length||saved.allocations.some(a=>requested.get(a.invoice_id)!==a.amount)||await db.prepare('SELECT 1 FROM ledger_payment_allocation_audit_issues WHERE source_id=?1').bind(p.id).first())return conflict('recorded payment allocation facts differ','record_changed');
  return saved;
}
const CASH_ACCOUNT_SQL="SELECT 1 FROM ledger_accounts WHERE id=?1 AND active=1 AND is_cash_type=1 AND account_type='asset'";
export type PaymentFacts=Pick<PaymentInput,'family_id'|'amount'|'currency'|'paid_at'|'allocations'|'account_id'>;
export async function paymentIdentity(v:PaymentInput){
  const key=await sha256('billing:key:'+v.idempotency_key),ref=v.txn_ref===null?null:await sha256('billing:ref:'+v.txn_ref);
  const fingerprint=await sha256(JSON.stringify(v.account_id===undefined?[v.family_id,v.amount,v.currency,v.paid_at,ref,v.allocations]:[v.family_id,v.amount,v.currency,v.paid_at,ref,v.allocations,v.account_id]));
  return {key,ref,fingerprint};
}
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Permanent reservation across request states. Confirmation may consume only its own reservation.
const NO_OTHER_REQUEST='SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM payment_requests WHERE (idempotency_key_hash=?1 OR txn_ref_hash=?2) AND (?3 IS NULL OR id<>?3))';
async function checkRequestIdentity(db:D1Database,key:string,ref:string|null,exceptId:string|null=null){
  if(!await db.prepare(NO_OTHER_REQUEST).bind(key,ref,exceptId).first())return conflict(undefined,'duplicate_record');
}
export async function guardRequestIdentity(ctx:Ctx,key:string,ref:string|null,exceptId:string|null=null){
  await checkRequestIdentity(ctx.db,key,ref,exceptId);
  ctx.tx.assert(NO_OTHER_REQUEST,[key,ref,exceptId]);
}
// دين تقني (قرار أحمد 5 ديسمبر): الدفعة الأكبر من المستحق بتترفض، والرصيد الدائن غير المخصص غير مدعوم.
// السبب إن طبقة المطابقة بتشترط amount = Σallocations: ledger_legacy_payment_facts (0038:341) و
// ledger_legacy_payment_expected_lines (0095:46) وتريجرات billing_payment_reversal_allocated/_payment (0038:70,79)
// كلها بتفرض إن العكس = مبلغ الدفعة = مجموع التخصيصات، فمفيش مسار يحوّل جزء من دفعة لرصيد دائن.
// الحل المطلوب: credit_ledger.source_type='payment' + تعديل الأربعة كائنات دول، في بيلد مستقل بخطة ترحيل.
// Read and guard the same current balances for request creation and actual recording. No business writes here.
export async function checkPayment(ctx:Ctx,v:PaymentFacts){
  // 3D1: configurable clock skew, with an invariant five-minute ceiling. Exact replays bypass this check.
  const skew=Math.min(5,await readConfig(ctx.db,'finance.future_skew_minutes'));
  if(Date.parse(v.paid_at)>ctx.now.getTime()+skew*60*1000)return invalid('paid_at must not be more than '+skew+' minutes in the future','paid_at_future','date');
  const live=await ctx.db.prepare(LIVE_FAMILY_SQL).bind(v.family_id).first();
  if(!live)return conflict('family unavailable','invalid_state');
  const rows=await invoiceRows(ctx.db,v.allocations.map(a=>a.invoice_id)),byId=new Map(rows.map(r=>[r.id,r]));
  const allocations:AllocationView[]=v.allocations.map(a=>{
    const i=byId.get(a.invoice_id);
    // Uniform error: sales cannot use this route to read another family's invoice details or balance.
    if(!i||i.family_id!==v.family_id||i.currency!==v.currency||!Number.isSafeInteger(i.total)||!Number.isSafeInteger(i.allocated)||i.allocated<0
      ||!((i.status==='open'&&i.allocated===0)||(i.status==='partial'&&i.allocated>0)))return conflict('invoice cannot accept allocation','invalid_state');
    // QA المرحلة 2 (5 ديسمبر): التخصيص الأكبر من المتبقي بياخد سبب الرصيد (والرسالة العربية بتقول إن الرصيد مش كافي)،
    // مع الحفاظ على نفس كود الخطأ ونفس نص الرسالة عشان مفيش عميل أو اختبار يتكسر.
    if(a.amount>i.total-i.allocated)return conflict('invoice cannot accept allocation','amount_exceeds_due');
    // رقم الفاتورة المقروء بيتبعت بس لما يكون مخزّن (كل الفواتير الصادرة عندها رقم من 0137/0139)؛ الغياب = «غير متاح» في الشاشة.
    return {invoice_id:a.invoice_id,amount:a.amount,status:a.amount===i.total-i.allocated?'paid':'partial',...(i.reference?{invoice_reference:i.reference}:{})};
  });
  ctx.tx.assert(LIVE_FAMILY_SQL,[v.family_id]);
  for(const a of allocations){const i=byId.get(a.invoice_id)!;ctx.tx.assert(ASSERT_INVOICE,[i.id,i.family_id,i.currency,i.total,i.status,i.allocated]);}
  return {byId,allocations};
}
// Prepare financial writes in the caller's transaction; the caller owns commit/replay policy.
export async function planPayment(ctx:Ctx,v:PaymentFacts,{key,ref,fingerprint}:Awaited<ReturnType<typeof paymentIdentity>>,options:{beforeWrite?:()=>Promise<void>;duplicateAck?:boolean}={}):Promise<PaymentView>{
  const {byId,allocations}=await checkPayment(ctx,v);
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  await options.beforeWrite?.();
  const ledgerActive=await sourceEnabled(ctx.db,'payment');
  ctx.tx.assert("SELECT 1 FROM financial_source_types WHERE code='payment' AND active=?1",[ledgerActive?1:0]);
  if(ledgerActive)guardActor(ctx,await ledgerAuth(ctx));
  const accountId=v.account_id??null;
  if(accountId!==null){
    if(!await ctx.db.prepare(CASH_ACCOUNT_SQL).bind(accountId).first())return conflict('receiving account must be an active cash-type asset account','invalid_state');
    ctx.tx.assert(CASH_ACCOUNT_SQL,[accountId]);
  }
  const paymentId=ulid(),at=ctx.now.toISOString(),actor=ctx.tx.actor;
  // 0141 (قرار أحمد، رِلي المنسق 1:22 ص): رقم مقروء PAY/YYYY/NNNNN بعدّاد سنوي مستقل، زي الفواتير — بيتخزن وقت التسجيل
  // ومبيتشتقش من المعرف. الفهرس الفريد (journal, reference) هو الضمان الصارم، والقراءة بتاخد أعلى رقم في النطاق.
  const year=cairoToday(ctx.now).slice(0,4),prefix='PAY/'+year+'/';
  const maxRef=(await ctx.db.prepare("SELECT MAX(CAST(SUBSTR(reference,LENGTH(reference)-4) AS INTEGER)) AS m FROM payments WHERE journal='PAY' AND reference LIKE ?1").bind(prefix+'%').first<{m:number|null}>())?.m??0;
  const reference=prefix+String(maxRef+1).padStart(5,'0');
  ctx.tx.run("INSERT INTO payments(id,family_id,kind,amount,currency,paid_at,idempotency_key_hash,request_hash,txn_ref_hash,created_at,updated_at,created_by,account_id,journal,reference) VALUES(?1,?2,'payment',?3,?4,?5,?6,?7,?8,?9,?9,?10,?11,'PAY',?12)",
    [paymentId,v.family_id,v.amount,v.currency,v.paid_at,key,fingerprint,ref,at,actor,accountId,reference],
    {entity:'payments',entityId:paymentId,action:'create',after:{family_id:v.family_id,kind:'payment',amount:v.amount,currency:v.currency,paid_at:v.paid_at,reference,...(accountId!==null?{account_id:accountId}:{}),...(options.duplicateAck?{duplicate_ack:true}:{})}});
  for(const a of allocations){
    const allocationId=ulid(),old=byId.get(a.invoice_id)!;
    ctx.tx.run('INSERT INTO payment_allocations(id,payment_id,invoice_id,currency,amount,invoice_status_after,created_at,updated_at,created_by) VALUES(?1,?2,?3,?4,?5,?6,?7,?7,?8)',
      [allocationId,paymentId,a.invoice_id,v.currency,a.amount,a.status,at,actor],
      {entity:'payment_allocations',entityId:allocationId,action:'create',after:{payment_id:paymentId,invoice_id:a.invoice_id,amount:a.amount,currency:v.currency,invoice_status_after:a.status}});
    ctx.tx.run('UPDATE invoices SET status=?2,updated_at=?3 WHERE id=?1 AND deleted_at IS NULL AND status=?4',
      [a.invoice_id,a.status,at,old.status],{entity:'invoices',entityId:a.invoice_id,action:'update',before:{status:old.status},after:{status:a.status}});
  }
  // A19: active payment ledger is posted in the same batch as the actual receipt.
  if(ledgerActive)await stageNewPaymentLedger(ctx,paymentId,v);
  ctx.tx.emit('payment.recorded',{paymentId,familyId:v.family_id,amountMinor:v.amount,currency:v.currency});
  return {payment_id:paymentId,reference,amount:v.amount,currency:v.currency,allocations,...(ledgerActive?{}:{ledger_warning:PAYMENT_WITHOUT_JOURNAL_WARNING})};
}
export async function record(ctx:Ctx,input:unknown):Promise<PaymentView>{
  const p=ctx.auth.principal;
  // a staff user who is not owner/admin gets the administration message even with own scope (sales)
  if(p.kind==='user'&&p.role!=='owner'&&p.role!=='admin')throw new ApiError('forbidden','direct payment requires administration','not_permitted');
  requireScope(ctx.auth,'billing.recordPayment');
  if(p.kind!=='user')throw new ApiError('forbidden','direct payment requires administration','not_permitted');
  const limit=await allocationLimit(ctx.db),v=normalize(input,limit,true,true),identity=await paymentIdentity(v),{key,ref,fingerprint}=identity;
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // DECISIONS.md Q31: permanent idempotency; request-owned identity is never a direct-route replay.
  await guardRequestIdentity(ctx,key,ref);
  const existing=await replay(ctx.db,key,fingerprint,v);if(existing){await checkRequestIdentity(ctx.db,key,ref);return existing;}
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // Acknowledgment never overrides a permanent reference collision.
  if(ref!==null&&await ctx.db.prepare('SELECT 1 FROM payments WHERE txn_ref_hash=?1 AND idempotency_key_hash<>?2').bind(ref,key).first())return conflict(undefined,'duplicate_record');
  checkAllocationLimit(v.allocations.length,limit);
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  let pending:Awaited<ReturnType<typeof guardPossibleDuplicate>>=[];
  // الإقرار بيسجّل الدفعة المنفصلة بس — مفيش رفض تلقائي للطلبات المطابقة بدون دليل إيصال؛ الطلب يفضل معلق لمراجعة منفصلة.
  const result=await planPayment(ctx,v,identity,{duplicateAck:v.duplicate_ack,beforeWrite:async()=>{pending=await guardPossibleDuplicate(ctx,v,v.duplicate_ack===true,null,true);}});
  try{await ctx.tx.commit();}
  catch(e){
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    if(pending.length&&/family_anonymized/i.test(String(e)))return conflict(undefined,'duplicate_record');
    if(!ledgerConflict(e)&&!/UNIQUE constraint failed: payments\.|billing_family_closed|billing_allocation_conflict|billing_payment_deferral_conflict|billing_request_(rejection_conflict|supersede_conflict)/i.test(String(e)))throw e;
    const winner=await replay(ctx.db,key,fingerprint,v);if(winner){await checkRequestIdentity(ctx.db,key,ref);return winner;}
    return conflict('payment conflicts with existing records','record_changed');
  }
  return result;
}
export async function list(ctx:Ctx,kind:'invoices'|'payments',q:Record<string,string[]|undefined>){
  requireScope(ctx.auth,'billing.read');
  if(Object.keys(q).some(k=>!['family_id','limit','cursor','status','reference','count','review','q'].includes(k)||q[k]?.length!==1))return invalid('invalid query parameters','field_unknown');
  const status=q.status?.[0]??null,family=q.family_id?.[0]??null,cursor=q.cursor?.[0]??'',raw=q.limit?.[0]??'50',limit=Number(raw);
  if((family!==null&&!isId(family))||(q.cursor!==undefined&&!isId(cursor)))return invalid('invalid family or cursor','field_invalid_format');
  if(status!==null&&(kind!=='invoices'||!['open','partial','paid','void'].includes(status)))return invalid('invalid status','field_invalid_format','status');
  // 0140 (أحمد 12:48 ص): الشاشة بتقبل رقم الفاتورة (INV/YYYY/NNNNN أو INV-XXXXXXXX) بدل المعرّف الداخلي.
  // فلتر «مراجعة مطلوبة» (QA المحاسب 5 ديسمبر): invoices بس، والقيمة الوحيدة المقبولة required.
  const review=q.review?.[0]??null;
  if(review!==null&&(kind!=='invoices'||review!=='required'))return invalid('invalid review filter','field_invalid_format','review');
  const ref=q.reference?.[0]??null;
  if(ref!==null&&(kind!=='invoices'||!/^(INV-[A-Za-z0-9]{8}|INV\/\d{4}\/\d{5})$/.test(ref)))return invalid('invalid invoice reference','field_invalid_format');
  if(!/^[1-9][0-9]*$/.test(raw)||!Number.isSafeInteger(limit)||limit>MAX_PAGE_SIZE)return invalid('invalid page size','field_invalid_format','limit');
  // بحث نصي على السيرفر: بيدخل في نفس فلتر القايمة والعدّ، فالندّافة والعدّاد بيتقاسوا عليه (عيب QA 5 ديسمبر).
  const qRaw=q.q?.[0]??null,search=qRaw===null?null:qRaw.trim();
  if(search!==null&&(search.length===0||search.length>60))return invalid('invalid search','field_invalid_format','q');
  const rows=await listRows(ctx.db,kind,family,cursor,limit+1,status,ref,review,search),page=rows.slice(0,limit) as ({id:string;family_id:string;total?:number;status?:string;allocated?:number})[];
  // Family names for any human user who holds billing.read (route-guarded: owner, admin, accountant). Decision 5 Dec: whoever may view the invoice sees the name.
  // Service tokens get null with state 'restricted'. Anonymized cards give null with state 'erased'.
  const p=ctx.auth.principal,human=p.kind==='user';
  // الفاتورة الصادرة مستند: اسمها وحالتها من اللقطة المخزنة وقت الإصدار، من نفس المصدر اللي /document بيقرا منه.
  // الاسم الحالي بيتبدل بإعادة تسمية الأسرة، فمينفعش يظهر جنب رقم فاتورة صادرة (عيب QA 5 ديسمبر).
  const fams=human&&kind!=='invoices'?await familyNameStates(ctx.db,page.map(r=>r.family_id)):new Map<string,{name:string|null;state:string}>();
  const shaped=page.map(r=>{
    const row=r as typeof r & {family_name_snapshot?:string|null;family_name_state_snapshot?:string|null};
    // الأعمدة المخزنة نفسها مبتطلعش في جسم الرد — القايمة بتاخد الاسم والحالة بس.
    const {family_name_snapshot,family_name_state_snapshot,...plain}=row;
    const live=fams.get(r.family_id);
    const name=kind==='invoices'?family_name_snapshot??null:live?.name??null;
    const state=kind==='invoices'?family_name_state_snapshot??'unknown':live?.state??'unknown';
    const base={...plain,family_name:human?name:null,family_name_state:human?state:'restricted'};
    if(kind!=='invoices')return base;
    if((base as {reference?:string|null}).reference==null)console.error('posted invoice without stored reference',JSON.stringify({invoice_id:r.id}));
    const {allocated,cash,...rest}=base as typeof base & {cash?:number},total=r.total!;
    const remaining=r.status==='void'?0:Number.isSafeInteger(allocated)&&allocated!>=0&&allocated!<=total?total-allocated!:null;
    // FIN-47: paid_amount نقدي بس زي المستند، والمسدد الكلي في settled — اسمين لرقمين مختلفين، مش اسم واحد لرقمين.
    return {...rest,paid_amount:Number.isSafeInteger(cash)?cash:null,settled:Number.isSafeInteger(allocated)?allocated:null,remaining};
  });
  // «1-80 / الإجمالي»: العدّ بيتحسب على نفس الفلاتر، وبيتبعت بس لما الشاشة تطلبه (count=1) عشان شكل الرد القديم ما يتغيرش.
  const wantTotal=q.count?.[0]==='1';
  const total=wantTotal?await countRows(ctx.db,kind,family,status,ref,review,search):undefined;
  // «منها N فواتير لفترات مستقبلية»: العدّ من السيرفر على نفس الفلاتر — الفواتير المستقبلية مش لازم تبقى في الصفحة المحمّلة.
  const future=wantTotal&&kind==='invoices'?await futureInvoiceTotals(ctx.db,family,status,ref,review,search):undefined;
  return {rows:shaped,next_cursor:rows.length>limit?page[page.length-1]!.id:null,...(total===undefined?{}:{total}),...(future===undefined?{}:{future_total:future})};
}

/**
 * بيانات الفاتورة الصادرة لصورة الفاتورة: من السجل المخزن (invoices + invoice_lines) مش من الذاكرة. billing.read بس.
 * الخصم لكل بند = خصم البند + نصيبه من خصم الفاتورة (متخزن مجمّع). مسودة/مش موجودة ← 404.
 */
export async function invoiceDocument(ctx:Ctx,id:string){
  requireScope(ctx.auth,'billing.read');
  if(!isId(id))return invalid('invalid invoice id','field_invalid_format');
  const inv=await ctx.db.prepare('SELECT id,family_id,reference,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,family_name_snapshot,family_name_state_snapshot FROM invoices WHERE id=?1 AND deleted_at IS NULL').bind(id).first<{family_name_snapshot:string|null;family_name_state_snapshot:string|null;id:string;family_id:string;reference:string|null;period_start:string;period_end:string;due_date:string;currency:string;subtotal:number;discount_total:number;total:number;status:string;created_at:string}>();
  if(!inv){
    // مسودة: لسه متصدرتش، مفيش صورة. بنرجّع حالتها بس (من التاريخ، آخر نسخة).
    // family_id مع الحالة: دايالوج المسودة بيقدّم زر «فتح شاشة الإصدار» للأسرة صاحبة المسودة (طلب أحمد ٢:٢٠ ص)
    const d=await ctx.db.prepare('SELECT h.status AS status,h.invoice_id AS invoice_id,d.family_id AS family_id,d.reference AS reference FROM invoice_draft_history h JOIN invoice_drafts d ON d.id=h.draft_id WHERE h.draft_id=?1 ORDER BY h.version DESC LIMIT 1').bind(id).first<{status:string;invoice_id:string|null;family_id:string;reference:string|null}>();
    if(!d)throw new ApiError('not_found','invoice not found');
    return {draft:{status:d.status,invoice_id:d.invoice_id,family_id:d.family_id,reference:d.reference}}; // المرجع من العمود بس: مسودة بلا مرجع مخزن ← null والشاشة بتقول «مسودة» (رِلي المنسق 7:35 م)
  }
  const lines=(await ctx.db.prepare(`SELECT l.subscription_id AS subscription_id,l.amount AS amount,l.discount_amount AS discount_amount,c.name AS child_name,p.key AS package_key
    FROM invoice_lines l LEFT JOIN subscriptions s ON s.id=l.subscription_id LEFT JOIN children c ON c.id=s.child_id LEFT JOIN packages p ON p.id=s.package_id
    WHERE l.invoice_id=?1 AND l.deleted_at IS NULL ORDER BY l.created_at,l.id`).bind(id).all<{subscription_id:string;amount:number;discount_amount:number;child_name:string|null;package_key:string|null}>()).results;
  // المستند بيقرا اللقطة اللي اتكتبت وقت الإصدار، مش دليل الأسر الحيّ (قرار 5 ديسمبر): الدمج وإعادة التسمية
  // مش بيغيّروا مستند صادر. صف قديم من غير لقطة = «مش مثبت» ← المستند يقفل، وممنوع الرجوع للاسم الحيّ.
  const p=ctx.auth.principal;
  // السداد من نفس استعلام القايمة (قراءة بس). النقدي منفصل عن الإشعارات الدائنة؛ المتبقي = الإجمالي - المسدد (null لو مش متاح، مش صفر).
  const st=await invoiceSettlement(ctx.db,id),settled=st&&st.allocated>=0&&st.allocated<=inv.total?st.allocated:null;
  // اسم الطفل نفس قاعدة اسم الأسرة: لأي مستخدم بشري معاه billing.read (المالك والإدارة والمحاسب)؛ رموز الخدمة ترجع null.
  const human=p.kind==='user',shown=human?lines.map(l=>({...l,child_name:l.child_name==='[REDACTED]'?'مخفي بطلب صاحبه':l.child_name})):lines.map(l=>({...l,child_name:null})); // القيمة المخزنة «[REDACTED]» ممنوع تخرج من الـ API خام — التسمية العربية الآمنة بتتكتب هنا (Dot 11)
  const voidReason=inv.status==='void'?(await ctx.db.prepare("SELECT v.reason_code AS r FROM invoice_draft_history c JOIN invoice_draft_history v ON v.draft_id=c.draft_id AND v.status IN ('voided','returned') WHERE c.invoice_id=?1 AND c.status='confirmed' ORDER BY v.version DESC LIMIT 1").bind(id).first<{r:string|null}>())?.r??null:null;
  // FIN-47: الصورة محتاجة تعرف كل جزء سدّد بأي طريقة. paid_amount نقدي بس (زي ما هو)، والاتنين التانيين null لو مش متاحين — مش صفر.
  const creditOk=st!==null&&st.creditApplied>=0&&st.creditApplied<=inv.total,noteOk=st!==null&&st.creditNote>=0&&st.creditNote<=inv.total;
  // م214: فاتورة ملغاة كان عليها نقدي اتعكس لرصيد الأسرة: المبلغ المتحول بيتحسب من تخصيصات الدفعات المعكوسة to_credit بس (قراءة بس). التصحيح النقدي بيطلع إيصال عكس بس مبيعملش رصيد، فميدخلش في الجمع (م216). null لو مش ملغاة أو القيمة مش سليمة.
  // م218: المبلغ المتحول = مجموع تخصيصات الفاتورة دي اللي دفعاتها اتعكست to_credit بس. السقف الصح هو إجمالي كل التخصيصات اللي اتسجلت على الفاتورة (مش إجمالي الفاتورة): دفعتين اتعكسوا لرصيد على نفس الفاتورة مجموعهم يعدّي إجماليها بحق. القيمة اللي فوق إجمالي التخصيصات (أو مش عدد صحيح آمن) = عيب بيانات: بنخفي الجملة ونسجّل ده بدل ما نطبع رقم غلط.
  const rr=inv.status==='void'?await ctx.db.prepare("SELECT COALESCE(SUM(CASE WHEN EXISTS(SELECT 1 FROM payment_reversals r JOIN payment_reversal_receipts s ON s.id=r.id WHERE r.payment_id=a.payment_id AND r.mode='to_credit') THEN a.amount ELSE 0 END),0) AS n,COALESCE(SUM(a.amount),0) AS every FROM payment_allocations a WHERE a.invoice_id=?1 AND a.deleted_at IS NULL").bind(id).first<{n:number;every:number}>():null;
  const returnedOk=rr&&Number.isSafeInteger(rr.n)&&Number.isSafeInteger(rr.every)&&rr.n>=0&&rr.n<=rr.every?rr.n:null;
  if(rr&&returnedOk===null)console.error('returned_as_credit out of range',JSON.stringify({invoice_id:id,returned:rr.n,allocated:rr.every}));
  // رقم الفاتورة المعروض: عمود مخزّن (0137) — المسودة البديلة وإعادة الإصدار بتوارث مرجع الأصلية، وكل الشاشات بتقرأ نفس القيمة (أحمد 6:54 م). مفيش اشتقاق من المعرف: null على فاتورة مرحّلة خطأ داتا يتسجّل (رِلي المنسق 7:35 م).
  if(inv.reference===null)console.error('posted invoice without stored reference',JSON.stringify({invoice_id:inv.id}));
  // اللقطة نفسها مش بتطلع في جسم الفاتورة (كانت بتتسرب لرموز الخدمة مع الصف كله) — الاسم بيطلع في الحقل المخصص بس.
  const {family_name_snapshot:_n,family_name_state_snapshot:_s,...invPublic}=inv;
  return {invoice:invPublic,reference:inv.reference,void_reason:voidReason,returned_as_credit:returnedOk,lines:shown,// رمز الخدمة مالوش هوية بشرية: مفيش اسم ومفيش حالة حقيقية — restricted، والـrenderer بيقفل المستند.
    family_name:p.kind==='user'?inv.family_name_snapshot??null:null,family_name_state:p.kind==='user'?inv.family_name_state_snapshot??null:'restricted',paid_amount:st&&st.cash>=0&&st.cash<=inv.total?st.cash:null,credit_applied:creditOk?st.creditApplied:null,credit_note_reduction:noteOk?st.creditNote:null,remaining:inv.status==='void'?0:settled===null?null:inv.total-settled};
}
