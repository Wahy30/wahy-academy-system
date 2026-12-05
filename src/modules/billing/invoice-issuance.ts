// Service-only pilot, no HTTP or commercial price calculation. Unconfirmed, owner to confirm; reviewed by ChatGPT only.
import { invoicePostingDay,sourceEnabled } from './ledger-legacy';
import { ApiError } from '../../contracts/api';
import { CURRENCIES, type Currency } from '../../contracts/types';
import { cairoToday, isIsoDate } from '../../shared/time';
import { ulid } from '../../shared/ulid';
import { FAMILY_AND_MERGED_SQL, familyNameStates } from '../families/queries';
import { LIVE_FAMILY_SQL } from './queries';
import { invalid, conflict, isId, sha256 } from './validation';
import { requireScope, type Ctx } from './service';
import { discountPolicy,discountDecision } from './invoice-drafts';
import { guardConfirmedInvoicePrices } from './price-confirmation';
import { appendSystemMessage } from '../chatter/service';

const MAX_LINES=50; // Bounded pilot transaction; not a commercial rule.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
interface Line{subscription_id:string;currency:Currency;amount:number;discount_amount:number}
interface Input{family_id:string;period_start:string;period_end:string;due_date:string;invoice_date:string;currency:Currency;subtotal:number;discount_total:number;total:number;idempotency_key:string;lines:Line[]}
interface Receipt{invoice_id:string;posting_date?:string;shifted_from?:string|null}
interface Saved extends Receipt{request_hash:string;created_by:string;family_id:string;deleted_at:string|null}
function obj(v:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))return invalid('invalid invoice fields','field_invalid_format');
  return v as Record<string,unknown>;
}
const has=(v:unknown,k:string)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.prototype.hasOwnProperty.call(v,k);
function id(v:unknown):string{if(!isId(v))return invalid('invalid invoice reference','field_invalid_format');return v;}
function date(v:unknown):string{if(!isIsoDate(v))return invalid('invalid invoice date','field_invalid_format');return v;}
function money(v:unknown,min=0):number{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<min||Object.is(v,-0))return invalid('invalid invoice amount in minor units','field_invalid_format');return v;}
function normalize(input:unknown,today:string):Input{
  const keys=['family_id','period_start','period_end','due_date','currency','subtotal','discount_total','total','idempotency_key','lines'],
    v=obj(input,has(input,'invoice_date')?[...keys,'invoice_date']:keys);
  const family_id=id(v.family_id),period_start=date(v.period_start),period_end=date(v.period_end),due_date=date(v.due_date),
    // تاريخ الفاتورة = تاريخ القيد. افتراضيًا النهاردة (بتوقيت القاهرة) لو الطالب مبعتهوش.
    invoice_date=v.invoice_date===undefined?today:date(v.invoice_date);
  if(period_end<=period_start)return invalid('invalid invoice period','field_invalid_format');
  if(!CURRENCIES.includes(v.currency as Currency))return invalid('explicit supported currency required','field_invalid_format');
  const currency=v.currency as Currency,subtotal=money(v.subtotal,1),discount_total=money(v.discount_total),total=money(v.total,1);
  if(discount_total>subtotal||total!==subtotal-discount_total)return invalid('invoice totals mismatch','field_invalid_format');
  if(typeof v.idempotency_key!=='string'||!UUID.test(v.idempotency_key))return invalid('invoice idempotency key must be UUID v4','field_invalid_format');
  if(!Array.isArray(v.lines)||v.lines.length<1||v.lines.length>MAX_LINES)return invalid('expected 1–50 invoice lines','field_invalid_format');
  let remainingSubtotal=subtotal,remainingDiscount=discount_total;const seen=new Set<string>();
  const lines=Array.from(v.lines,(raw:unknown):Line=>{
    const l=obj(raw,['subscription_id','currency','amount','discount_amount']),subscription_id=id(l.subscription_id),amount=money(l.amount,1),discount_amount=money(l.discount_amount);
    if(l.currency!==currency||seen.has(subscription_id)||discount_amount>amount||amount>remainingSubtotal||discount_amount>remainingDiscount)return invalid('invoice line currency, reference or totals mismatch','field_invalid_format');
    seen.add(subscription_id);remainingSubtotal-=amount;remainingDiscount-=discount_amount;return {subscription_id,currency,amount,discount_amount};
  }).sort((a,b)=>a.subscription_id.localeCompare(b.subscription_id));
  if(remainingSubtotal!==0||remainingDiscount!==0)return invalid('invoice line totals mismatch','field_invalid_format');
  return {family_id,period_start,period_end,due_date,invoice_date,currency,subtotal,discount_total,total,idempotency_key:v.idempotency_key.toLowerCase(),lines};
}
const ACTOR_SQL="SELECT 1 FROM users WHERE id=?1 AND role=?2 AND active=1 AND deleted_at IS NULL";
const NO_OVERLAP_SQL="SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM invoices WHERE family_id IN "+FAMILY_AND_MERGED_SQL+" AND currency=?6 AND status<>'void' AND period_start<?3 AND period_end>?2)";
const LINE_SQL="SELECT 1 FROM subscriptions WHERE id=?1 AND family_id=?2 AND currency=?3 AND deleted_at IS NULL AND start_date<?5 AND (end_date IS NULL OR end_date>?4) AND (end_date IS NULL OR end_date>start_date)";
const byKey=(db:D1Database,key:string)=>db.prepare('SELECT r.invoice_id,r.request_hash,r.created_by,i.family_id,i.deleted_at FROM invoice_issuances r JOIN invoices i ON i.id=r.invoice_id WHERE r.idempotency_key_hash=?1').bind(key).first<Saved>();
/** الرد الموحّد لأي إصدار/تأكيد: تاريخ الفاتورة وتاريخ القيد اللي اتسجل فعلاً، والفرق بينهم هو الزحزحة (بانر الفترة المقفولة). */
export async function invoiceReceipt(db:D1Database,id:string,now?:Date):Promise<Receipt>{
  const r=await db.prepare("SELECT i.invoice_date,(SELECT j.posting_date FROM journal_entries j WHERE j.source_type='invoice' AND j.source_id=i.id AND j.posting_kind='issue' AND j.status='posted') AS posting_date FROM invoices i WHERE i.id=?1").bind(id).first<{invoice_date:string|null;posting_date:string|null}>();
  const own=r?.invoice_date??null;
  // المسار القديم بيرحّل من حدث invoice.issued، فساعات القيد لسه مش موجود وقت الرد المتكرر — بنحسب نفس اليوم بنفس القاعدة.
  const posting=r?.posting_date??(own!==null&&now!==undefined&&await sourceEnabled(db,'invoice')?(await invoicePostingDay({db,now},own)).day:null);
  return posting===null?{invoice_id:id}:{invoice_id:id,posting_date:posting,shifted_from:own!==null&&own!==posting?own:null};
}
function replay(row:Saved,hash:string,actor:string,family:string):Receipt{
  if(row.request_hash!==hash||row.created_by!==actor||row.family_id!==family||row.deleted_at!==null)return conflict('invoice issuance conflicts with existing records','record_changed');
  return {invoice_id:row.invoice_id};
}
/** Caller supplies all facts explicitly. Same actor + key + normalized input returns the original ID, even after payment status changes.
 * No approval flag from input, no new permission grant, no HTTP route. The trusted context must carry existing billing authorization.
 */
/** 0145: أنواع بند الفاتورة المسموحة (CHECK في القاعدة). الإصدار الأول كله tuition، والفصل على 4040/4050/4060/4070 مؤجل للإصدار التاني. */
export const INVOICE_LINE_KINDS=['tuition','registration','courses','materials','other_income'] as const;
export const INVOICE_LINE_KIND:typeof INVOICE_LINE_KINDS[number]='tuition';

export async function issueInvoice(ctx:Ctx,input:unknown):Promise<Receipt>{
  requireScope(ctx.auth,'billing.recordPayment');
  const p=ctx.auth.principal;
  if(p.kind!=='user'||(p.role!=='owner'&&p.role!=='admin')||ctx.tx.actor!=='user:'+p.userId)throw new ApiError('forbidden','invoice issuance requires human administration');
  if(ctx.tx.pending!==0)throw new ApiError('conflict','invoice issuance requires a fresh transaction');
  const actor=ctx.tx.actor,actorArgs=[p.userId,p.role];
  if(!await ctx.db.prepare(ACTOR_SQL).bind(...actorArgs).first())throw new ApiError('forbidden','invoice issuer unavailable');
  const v=normalize(input,cairoToday(ctx.now)),family=v.family_id;
  if(!await ctx.db.prepare(LIVE_FAMILY_SQL).bind(family).first())return conflict('family unavailable','invalid_state');
  const key=await sha256('invoice:key:'+v.idempotency_key);
  const hash=await sha256(JSON.stringify([family,v.period_start,v.period_end,v.due_date,v.currency,v.subtotal,v.discount_total,v.total,v.lines]));
  const existing=await byKey(ctx.db,key);if(existing)return replay(existing,hash,actor,family);
  // AUD-015: reuse the draft policy and its commit-time settings guards for new legacy issues only.
  discountDecision(await discountPolicy(ctx,actorArgs),v);
  // تاريخ القيد = تاريخ الفاتورة، ولو شهرها مقفول بيتزحزح لأول فترة مفتوحة (مش رفض) — بيتحسب في الترحيل نفسه.
  // الفحص المسبق بيتم بس لما مصدر يومية الفواتير شغال: الكتابة القديمة (مصدر مقفول) بتفضل زي ما كانت.
  if(await sourceEnabled(ctx.db,'invoice'))await invoicePostingDay(ctx,v.invoice_date);
  const {invoice_id:invoiceId}=await stageInvoiceRows(ctx,v,key,hash,actorArgs);
  try{await ctx.tx.commit();}catch(e){
    if(!(e instanceof ApiError&&e.code==='conflict')&&!/billing_issuance_conflict|billing_family_closed|UNIQUE constraint failed: invoice_issuances\./i.test(String(e)))throw e;
    const winner=await byKey(ctx.db,key);
    if(winner){
      if(!await ctx.db.prepare(ACTOR_SQL).bind(...actorArgs).first()||!await ctx.db.prepare(LIVE_FAMILY_SQL).bind(family).first())return conflict('invoice issuance unavailable','invalid_state');
      return replay(winner,hash,actor,family);
    }
    return conflict('invoice issuance conflicts with existing records','record_changed');
  }
  return {invoice_id:invoiceId};
}

// Controlled replacement exception: only exact-period void ancestors in this draft's immutable lineage.
// Ordinary issueInvoice retains its original all-status overlap rule.
const OVERLAP_IDS_SQL="SELECT i.id FROM invoices i WHERE i.family_id IN "+FAMILY_AND_MERGED_SQL+" AND i.currency=?6 AND i.status<>'void' AND i.period_start<?3 AND i.period_end>?2";
const DRAFT_NO_OVERLAP_SQL="SELECT 1 WHERE NOT EXISTS("+OVERLAP_IDS_SQL+" AND NOT EXISTS(SELECT 1 FROM invoice_drafts current JOIN invoice_drafts prior ON prior.root_id=current.root_id JOIN invoice_draft_history issued ON issued.draft_id=prior.id AND issued.status='confirmed' JOIN invoice_draft_history terminal ON terminal.draft_id=prior.id AND terminal.version=3 AND terminal.status='returned' WHERE current.id=?4 AND prior.id<>current.id AND issued.invoice_id=i.id AND (i.status,i.period_start,i.period_end,i.currency)=('void',?2,?3,current.currency) AND i.deleted_at IS NULL AND i.id IN (SELECT value FROM json_each(?5)) AND NOT EXISTS(SELECT 1 FROM payment_allocations a WHERE a.invoice_id=i.id AND NOT EXISTS(SELECT 1 FROM payment_reversals r JOIN payment_reversal_receipts s ON s.id=r.id WHERE r.payment_id=a.payment_id))))";
/** Separate bounded-depth checks, rather than expanding reconciliation inside the lineage query.
 * Tx asserts run before writes. The caller supplies an already-persisted invoice ID.
 */
export async function guardReconciledInvoice(ctx:Ctx,id:string,requireSinglePosting=false){
  // قرار 5 ديسمبر: ledger_legacy_invoice_posting_mismatches بقى تقرير رصد مش بلوكر، فاتشال من مسار المنع.
  // اللي بيمنع التصحيح: المستند سليم (valid=1) وقيده مُرحّل، وشكل القيد بيتفحص في تريجرات التأكيد.
  const checks=[
    'SELECT 1 FROM ledger_legacy_invoice_facts WHERE source_id=?1 AND valid=1',
    "SELECT 1 FROM journal_entries WHERE source_type='invoice' AND source_id=?1 AND posting_kind='issue' AND status='posted'",
  ];
  if(requireSinglePosting)checks.push("SELECT 1 WHERE (SELECT COUNT(*) FROM journal_entries WHERE source_type='invoice' AND source_id=?1)=1");
  for(const sql of checks){if(!await ctx.db.prepare(sql).bind(id).first())return conflict('invoice must reconcile before correction','invalid_state');ctx.tx.assert(sql,[id]);}
}
// AUD-010: the same two reconciliation predicates as guardReconciledInvoice(false),
// checked over the complete, bounded ancestor set without one D1 round trip/guard per ancestor.
async function guardReconciledAncestors(ctx:Ctx,ids:string[]){
  if(!ids.length)return;
  const args=[JSON.stringify(ids)],checks=[
    "SELECT COUNT(DISTINCT source_id) FROM ledger_legacy_invoice_facts WHERE source_id IN (SELECT value FROM json_each(?1)) AND valid=1 HAVING COUNT(DISTINCT source_id)=json_array_length(?1)",
    "SELECT COUNT(DISTINCT source_id) FROM journal_entries WHERE source_type='invoice' AND posting_kind='issue' AND status='posted' AND source_id IN (SELECT value FROM json_each(?1)) HAVING COUNT(DISTINCT source_id)=json_array_length(?1)",
  ];
  for(const sql of checks){if(!await ctx.db.prepare(sql).bind(...args).first())return conflict('invoice must reconcile before correction','invalid_state');ctx.tx.assert(sql,args);}
}
async function stageInvoiceRows(ctx:Ctx,v:Input,key:string,hash:string,actorArgs:string[],draftId?:string):Promise<Receipt>{
  const family=v.family_id,actor=ctx.tx.actor;
  // Claude (accountant) Q4: only same-currency invoices overlap; a USD and an EGP invoice for the same period are allowed. ?4 draft id, ?5 json ids, ?6 currency.
  const periodArgs:(string|null)[]=[family,v.period_start,v.period_end,draftId??null,'[]',v.currency];
  const overlapSql=draftId===undefined?NO_OVERLAP_SQL:DRAFT_NO_OVERLAP_SQL;
  const overlaps=draftId===undefined?[]:(await ctx.db.prepare(OVERLAP_IDS_SQL+' ORDER BY i.id LIMIT 501').bind(...periodArgs).all<{id:string}>()).results;
  if(overlaps.length>500)return conflict('invoice overlap review limit 500 exceeded','too_many_matches');
  if(draftId!==undefined)periodArgs[4]=JSON.stringify(overlaps.map(i=>i.id));
  if(!await ctx.db.prepare(overlapSql).bind(...periodArgs).first())return conflict('invoice period already issued','duplicate_record');
  await guardReconciledAncestors(ctx,overlaps.map(i=>i.id));
  const lineArgs=v.lines.map(l=>[l.subscription_id,family,v.currency,v.period_start,v.period_end]);
  for(const args of lineArgs)if(!await ctx.db.prepare(LINE_SQL).bind(...args).first())return conflict('invoice subscription unavailable or currency mismatch','invalid_state');
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  await guardConfirmedInvoicePrices(ctx,v.lines.map(l=>l.subscription_id));
  ctx.tx.assert(ACTOR_SQL,actorArgs);ctx.tx.assert(LIVE_FAMILY_SQL,[family]);ctx.tx.assert(overlapSql,periodArgs);
  for(const args of lineArgs)ctx.tx.assert(LINE_SQL,args);
  const invoiceId=ulid(),at=ctx.now.toISOString(),receiptId=ulid();
  // الرقم واحد في كل مكان (أحمد 6:54 م): إعادة الإصدار بتوارث مرجع المسودة البديلة (= مرجع الأصلية). الإصدار الجديد (رِلي المنسق 8:03 م): مرجع تسلسلي فريد بيتخزن وقت الإصدار — ممنوع الاشتقاق من المعرف. التحقق من عدم التصادم جوه نفس المعاملة.
  const draftRef=draftId===undefined?null:(await ctx.db.prepare('SELECT reference FROM invoice_drafts WHERE id=?1').bind(draftId).first<{reference:string|null}>())?.reference??null;
  // 0140 (قرار أحمد، رِلي المنسق 10:18:55 م): الصيغة {journal}/{year}/{seq} — السنة من تاريخ الإصدار بتوقيت القاهرة،
  // والتسلسل = أعلى رقم موجود في نطاق البادئة + 1 (بيتصفّر كل سنة، ومفيش أعادة استخدام بعد حذف لأن الحذف ممنوع).
  const year=cairoToday(ctx.now).slice(0,4),prefix='INV/'+year+'/';
  let reference=draftRef;
  if(reference===null){
    const m=await ctx.db.prepare("SELECT MAX(CAST(SUBSTR(reference,10) AS INTEGER)) AS m FROM (SELECT reference FROM invoices WHERE reference LIKE ?1 UNION ALL SELECT reference FROM invoice_drafts WHERE reference LIKE ?1)").bind(prefix+'%').first<{m:number|null}>();
    reference=prefix+String((m?.m??0)+1).padStart(5,'0');
  // الرقم الموروث بيتثبت جوه معاملة الإصدار نفسها؛ إعادة الإصدار في سنة مختلفة عن سنة الرقم ممنوعة برسالة واضحة (أصرم من أودو).
  }else if(!reference.startsWith(prefix))return conflict('invoice year must match its number','field_invalid_format');
  // الحجز بتحديث واحد جوه معاملة الإصدار: الإدخال بلا رقم ثم UPDATE يربط الرقم بالصف؛ الفهرس الفريد (journal, reference) ضمان صارم،
  // والمسار بيعيد المحاولة كلها عند تعارض الفهرس (finance-api confirmInvoiceDraftRoute).
  // لقطة الاسم والحالة بتتكتب في نفس جملة الإصدار (قرار 5 ديسمبر): مستحيل يطلع اسم بلا حالة أو حالة بلا اسم،
  // والمستند بعد كده بيقرا منها بس — مش من دليل الأسر الحيّ، فالدمج أو إعادة التسمية مش بيغيّروا مستند صادر.
  const snap=(await familyNameStates(ctx.db,[family])).get(family);
  if(!snap)throw new ApiError('validation','family not found');
  ctx.tx.run("INSERT INTO invoices(id,family_id,reference,period_start,period_end,due_date,invoice_date,currency,subtotal,discount_total,total,status,created_at,created_by,updated_at,family_name_snapshot,family_name_state_snapshot) VALUES(?1,?2,NULL,?3,?4,?5,?14,?6,?7,?8,?9,'open',?10,?11,?10,?12,?13)",
    [invoiceId,family,v.period_start,v.period_end,v.due_date,v.currency,v.subtotal,v.discount_total,v.total,at,actor,snap.name,snap.state,v.invoice_date],{entity:'invoices',entityId:invoiceId,action:'create',after:{family_id:family,period_start:v.period_start,period_end:v.period_end,due_date:v.due_date,currency:v.currency,subtotal:v.subtotal,discount_total:v.discount_total,total:v.total,status:'open'}});
  // الشاتر (5 ديسمبر): صف نظام في **نفس ترانزاكشن** الإصدار — لو الإصدار فشل مفيش صف، ولو نجح الصف موجود. مفيش نص حر: meta منظمة.
  appendSystemMessage(ctx.tx,{source:'billing',code:'invoice.created',entityType:'invoice',entityId:invoiceId,at,meta:[{field:'reference',label:'الرقم',from:null,to:reference},{field:'state',label:'الحالة',from:null,to:'open'},{field:'total',label:'الإجمالي',from:null,to:String(v.total)}]});
  ctx.tx.run("UPDATE invoices SET journal='INV',reference=?2 WHERE id=?1 AND reference IS NULL",[invoiceId,reference],{entity:'invoices',entityId:invoiceId,action:'update',before:{reference:null},after:{reference}});
  for(const l of v.lines){
    const lineId=ulid();
    // 0145: نوع البند بيتثبت وقت الإصدار (كل الخدمات الحالية tuition) — مش بيتحسب وقت التقرير.
    ctx.tx.run('INSERT INTO invoice_lines(id,invoice_id,subscription_id,currency,amount,discount_amount,kind,created_at,created_by,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?8)',
      [lineId,invoiceId,l.subscription_id,l.currency,l.amount,l.discount_amount,INVOICE_LINE_KIND,at,actor],{entity:'invoice_lines',entityId:lineId,action:'create',after:{invoice_id:invoiceId,...l,kind:INVOICE_LINE_KIND}});
  }
  ctx.tx.run('INSERT INTO invoice_issuances(id,invoice_id,idempotency_key_hash,request_hash,created_at,created_by) VALUES(?1,?2,?3,?4,?5,?6)',[receiptId,invoiceId,key,hash,at,actor],{entity:'invoice_issuances',entityId:receiptId,action:'create',after:{invoice_id:invoiceId}});
  ctx.tx.emit('invoice.issued',{invoiceId,familyId:family});
  return {invoice_id:invoiceId};
}
/** Trusted billing draft orchestration only. No commit: confirmation adds ledger and immutable history in the same Tx. */
/** QA 5 ديسمبر (طلب أحمد): سبب منع إصدار المسودة يتقال على الصفحة من أول ما تفتح، بنفس قاعدة الإصدار بالظبط.
 * بيرجّع نص عربي جاهز لو المنع مؤكد، وnull لو المسودة قابلة للإصدار. مبيغيّرش أي حكم: الإصدار نفسه بيفحص تاني. */
export async function draftIssueBlock(db:D1Database,draftId:string):Promise<string|null>{
  const d=await db.prepare("SELECT d.family_id,d.currency,d.period_start,d.period_end,s.status FROM invoice_drafts d JOIN invoice_draft_state s ON s.draft_id=d.id WHERE d.id=?1").bind(draftId).first<{family_id:string;currency:string;period_start:string;period_end:string;status:string}>();
  if(!d)return null;
  if(d.status==='superseded')return 'المسودة دي اتستبدلت بتصحيح، فمش قابلة للإصدار. افتح المسودة الجديدة من قايمة المسودات.';
  if(d.status==='cancelled')return 'المسودة دي ملغاة، فمش قابلة للإصدار.';
  if(d.status==='confirmed')return 'المسودة دي اتصدرت قبل كده، فمش قابلة للإصدار تاني.';
  if(d.status!=='draft')return null;
  const args:(string|null)[]=[d.family_id,d.period_start,d.period_end,draftId,'[]',d.currency];
  const overlaps=(await db.prepare(OVERLAP_IDS_SQL+' ORDER BY i.id LIMIT 501').bind(...args).all<{id:string}>()).results;
  if(overlaps.length>500)return 'فيه أكتر من 500 فاتورة متداخلة مع الفترة دي. راجعها قبل الإصدار.';
  if(!overlaps.length)return null;
  args[4]=JSON.stringify(overlaps.map(i=>i.id));
  if(await db.prepare(DRAFT_NO_OVERLAP_SQL).bind(...args).first())return null;
  const blocking=await db.prepare("SELECT i.reference,i.status FROM invoices i WHERE i.id IN (SELECT value FROM json_each(?1)) AND i.status<>'void' ORDER BY i.created_at DESC LIMIT 1").bind(args[4]).first<{reference:string|null;status:string}>();
  const ref=blocking?.reference;
  return ref
    ?'الفترة دي عليها فاتورة تانية للأسرة رقم '+ref+'. مينفعش تتصدر مسودة تانية لنفس الفترة؛ راجع الفواتير الصادرة.'
    :'الفترة دي عليها فاتورة تانية للأسرة. مينفعش تتصدر مسودة تانية لنفس الفترة؛ راجع الفواتير الصادرة.';
}
export async function stageDraftInvoiceIssuance(ctx:Ctx,draftId:string,input:unknown):Promise<Receipt>{
  requireScope(ctx.auth,'billing.recordPayment');
  const p=ctx.auth.principal;
  if(p.kind!=='user'||(p.role!=='owner'&&p.role!=='admin')||ctx.tx.actor!=='user:'+p.userId)throw new ApiError('forbidden','invoice issuance requires human administration');
  const actorArgs=[p.userId,p.role],v=normalize(input,cairoToday(ctx.now)),family=v.family_id;
  if(!await ctx.db.prepare(ACTOR_SQL).bind(...actorArgs).first()||!await ctx.db.prepare(LIVE_FAMILY_SQL).bind(family).first())return conflict('invoice issuance unavailable','invalid_state');
  ctx.tx.assert("SELECT 1 FROM invoice_drafts d JOIN invoice_draft_state h ON h.draft_id=d.id WHERE d.id=?1 AND d.family_id=?2 AND d.currency=?3 AND d.period_start=?4 AND d.period_end=?5 AND d.due_date=?6 AND d.subtotal=?7 AND d.discount_total=?8 AND d.total=?9 AND h.status='draft'",[id(draftId),family,v.currency,v.period_start,v.period_end,v.due_date,v.subtotal,v.discount_total,v.total]);
  const key=await sha256('invoice:draft:'+draftId),hash=await sha256(JSON.stringify([family,v.period_start,v.period_end,v.due_date,v.currency,v.subtotal,v.discount_total,v.total,v.lines]));
  return stageInvoiceRows(ctx,v,key,hash,actorArgs,draftId);
}
