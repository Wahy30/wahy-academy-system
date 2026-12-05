// Phase B: provisional legacy adapter mapping. Owner to confirm; money logic reviewed by ChatGPT only.
import { cairoToday,isIsoDate } from '../../shared/time';
import type { EventEnvelope } from '../../contracts/events';
import type { HandlerCtx } from '../../contracts/module';
import type { Currency } from '../../contracts/types';
import { conflict,invalid } from './validation';
import { sourceId } from './ledger-common';
import { ulid } from '../../shared/ulid';
import { deferralDay,nextMonth } from './ledger-deferral';
import { isPeriodLocked,stageJournal,type LedgerStageCtx } from './ledger-posting';
import { ledgerSourceOff } from '../../shared/reason-text';

export const LEGACY_TYPES=['invoice','payment','refund'] as const;
export type LegacyType=(typeof LEGACY_TYPES)[number];
export interface LegacyDocument{source_type:LegacyType;source_id:string;posting_kind:string;currency:Currency;instant:string;amount:number;gross:number;discount:number;valid:number}
export interface LegacyIssue{source_type:string;source_id:string;issue:'invalid_source'|'missing'|'duplicate'|'orphan'|'amount_mismatch'|'unposted_draft'|'unsupported_source'|'cancellation_without_receipt'|'receipt_without_restore'|'restore_without_receipt'}
interface ExpectedLine{account_id?:string|null;role_code:string;is_category:number;currency:Currency;debit:number;credit:number}
interface Mapping{account_id:string;category_version_id:string|null}
export function legacyType(v:unknown):LegacyType{if(!LEGACY_TYPES.includes(v as LegacyType))return invalid('unsupported legacy source type');return v as LegacyType;}
export async function sourceEnabled(db:D1Database,type:LegacyType){
  const s=await db.prepare('SELECT active FROM financial_source_types WHERE code=?1').bind(type).first<{active:number}>();
  if(!s||(s.active!==0&&s.active!==1))return conflict('legacy source registry unavailable');
  return s.active===1;
}
export const document=(db:D1Database,type:LegacyType,id:string)=>db.prepare('SELECT * FROM ledger_legacy_documents WHERE source_type=?1 AND source_id=?2').bind(type,id).first<LegacyDocument>();
export const sourceIssues=async(db:D1Database,type:LegacyType,id:string)=>(await db.prepare('SELECT issue FROM ledger_legacy_issues WHERE source_type=?1 AND source_id=?2').bind(type,id).all<{issue:LegacyIssue['issue']}>()).results.map(r=>r.issue);
async function postingDate(db:D1Database,instant:string){
  const d=new Date(instant);
  if(!Number.isFinite(d.getTime())||d.toISOString()!==instant)return conflict('invalid legacy accounting timestamp');
  const day=cairoToday(d);if(!isIsoDate(day))return conflict('invalid legacy posting day');
  const calendar=await db.prepare("SELECT date(?1,printf('%+d minutes',offset_minutes)) AS day FROM ledger_cairo_utc_offsets_v1 WHERE ?1>=start_utc AND ?1<end_utc").bind(instant).first<{day:string|null}>();
  if(!calendar||calendar.day!==day)return conflict('Cairo accounting calendar unavailable or differs');return day;
}
async function mapping(db:D1Database,line:ExpectedLine):Promise<Mapping>{
  if(line.account_id!==undefined&&line.account_id!==null){
    const r=await db.prepare("SELECT id AS account_id,NULL AS category_version_id FROM ledger_accounts WHERE id=?1 AND active=1 AND is_cash_type=1 AND account_type='asset'").bind(line.account_id).first<Mapping>();
    if(!r)return conflict('legacy accounting mapping unavailable');return r;
  }
  const sql=line.is_category===1?"SELECT a.id AS account_id,h.id AS category_version_id FROM financial_categories c JOIN financial_category_history h ON h.category_id=c.id JOIN ledger_accounts a ON a.id=h.account_id WHERE c.code=?1 AND h.active=1 AND a.active=1 AND h.version=(SELECT MAX(h2.version) FROM financial_category_history h2 WHERE h2.category_id=c.id) AND a.account_type=c.category_type"
    :"SELECT id AS account_id,NULL AS category_version_id FROM ledger_accounts WHERE code=?1 AND active=1 AND account_type=CASE WHEN ?1='family_credit' THEN 'liability' ELSE 'asset' END";
  const result=await db.prepare(sql).bind(line.role_code).first<Mapping>();
  if(!result)return conflict('legacy accounting mapping unavailable');return result;
}
export async function stageLegacy(ctx:LedgerStageCtx,type:LegacyType,id:string,expected?:{amount:number;currency:string},allowDeferral=false){
  sourceId(id);
  const d=await document(ctx.db,type,id);
  if(!d||d.valid!==1||(expected&&(d.amount!==expected.amount||d.currency!==expected.currency)))return conflict('legacy source facts invalid');
  const issues=await sourceIssues(ctx.db,type,id);
  if(issues.some(i=>i!=='missing'))return conflict('legacy source has reconciliation differences');
  // الفواتير: تاريخ القيد هو تاريخ الفاتورة (وبيتزحزح لو شهرها مقفول). الدفعات والمرتجعات: يوم المستند زي ما هو.
  const day=type==='invoice'?await invoicePostingDayOf(ctx,id,d):await postingDate(ctx.db,d.instant);
  if(!issues.includes('missing')){
    const saved=await ctx.db.prepare("SELECT id,posting_date FROM journal_entries WHERE source_type=?1 AND source_id=?2 AND posting_kind=?3 AND status='posted'").bind(type,id,d.posting_kind).first<{id:string;posting_date:string}>();
    if(type==='payment'||type==='refund'){
      const table=type==='payment'?'ledger_payment_posting_dates':'ledger_refund_posting_dates';
      const dates=await ctx.db.prepare('SELECT original_date,posting_date,valid,deferred_journal_id FROM '+table+' WHERE source_id=?1').bind(id).first<{original_date:string|null;posting_date:string|null;valid:number;deferred_journal_id:string|null}>();
      if(!saved||!dates||dates.valid!==1||dates.original_date!==day||saved.posting_date!==dates.posting_date||dates.deferred_journal_id!==null&&saved.id!==dates.deferred_journal_id)return conflict('legacy posting date differs');
    }else if(!saved||saved.posting_date!==day)return conflict('legacy posting date differs');
    return {journal_id:saved.id,inserted:false};
  }
  // QA 5 ديسمبر: النص الإنجليزي القديم كان بيتمسح في الواجهة فالشاشة تقع على «البيانات اتغيّرت».
  // دلوقتي سبب منظّم + اسم المصدر بالعربي، زي رسوم البوابة بالظبط.
  if(!await sourceEnabled(ctx.db,type))return conflict(ledgerSourceOff(LEGACY_SOURCE_LABEL[type]??'اليومية'),'ledger_source_switched_off');
  const expectedLines=(await ctx.db.prepare('SELECT role_code,is_category,currency,debit,credit,account_id FROM ledger_legacy_expected_lines WHERE source_type=?1 AND source_id=?2 ORDER BY role_code').bind(type,id).all<ExpectedLine>()).results;

  // Same source facts and valid allocation state must still hold at the beginning of the atomic batch.
  ctx.tx.assert('SELECT 1 FROM ledger_legacy_documents WHERE source_type=?1 AND source_id=?2 AND posting_kind=?3 AND currency=?4 AND instant=?5 AND amount=?6 AND gross=?7 AND discount=?8 AND valid=1',[type,id,d.posting_kind,d.currency,d.instant,d.amount,d.gross,d.discount]);
  ctx.tx.assert("SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM ledger_legacy_issues WHERE source_type=?1 AND source_id=?2 AND issue<>'missing')",[type,id]);
  const r=type==='payment'?await stagePaymentLedger(ctx,d,expectedLines,allowDeferral):type==='refund'?await stageRefundLedger(ctx,d,expectedLines,allowDeferral):await stageMappedLegacy(ctx,d,day,expectedLines);
  return {...r,inserted:true};
}
export const LEGACY_SOURCE_LABEL:Record<string,string>={payment:'الدفعات',refund:'المرتجعات',invoice:'الفواتير'};
const handlerCtx=(ctx:HandlerCtx):LedgerStageCtx=>({db:ctx.env.DB,tx:ctx.tx,now:ctx.now});
// emittedBy is an ActorRef, not a module name. Authoritative source rows, not the envelope actor, supply posting facts.
export async function onLedgerInvoiceIssued(e:EventEnvelope<'invoice.issued'>,ctx:HandlerCtx){
  if(!await sourceEnabled(ctx.env.DB,'invoice'))return;
  await stageLegacy(handlerCtx(ctx),'invoice',e.payload.invoiceId);
}
export async function onLedgerPaymentRecorded(e:EventEnvelope<'payment.recorded'>,ctx:HandlerCtx){
  if(!await sourceEnabled(ctx.env.DB,'payment'))return;
  await stageLegacy(handlerCtx(ctx),'payment',e.payload.paymentId,{amount:e.payload.amountMinor,currency:e.payload.currency});
}
/** Event does not identify a refund. Treat as wake-up only. Never infer a single refund by order or time.
 * Stage up to two unreconciled actual matching rows atomically; larger sets fail and need bounded backfill.
 */
export async function onLedgerPaymentRefunded(e:EventEnvelope<'payment.refunded'>,ctx:HandlerCtx){
  const db=ctx.env.DB;if(!await sourceEnabled(db,'refund'))return;
  const payment=sourceId(e.payload.paymentId),amount=e.payload.amountMinor,currency=e.payload.currency;
  if(!Number.isSafeInteger(amount)||amount<=0||(currency!=='USD'&&currency!=='EGP'))return conflict('refund event facts invalid');
  const match=await db.prepare('SELECT 1 FROM refunds WHERE payment_id=?1 AND amount=?2 AND currency=?3 LIMIT 1').bind(payment,amount,currency).first();
  if(!match)return conflict('refund event has no matching recorded refund');
  const pending=(await db.prepare("SELECT r.id FROM refunds r WHERE r.payment_id=?1 AND r.amount=?2 AND r.currency=?3 AND EXISTS(SELECT 1 FROM ledger_legacy_issues i WHERE i.source_type='refund' AND i.source_id=r.id) ORDER BY r.id LIMIT 3").bind(payment,amount,currency).all<{id:string}>()).results;
  if(pending.length>2)return conflict('refund event requires bounded historical backfill');
  for(const r of pending)await stageLegacy(handlerCtx(ctx),'refund',r.id,{amount,currency});
}

// Shared posting primitive for already-persisted sources and new invoices staged by issuance.
// The confirmation history DB guard verifies new source facts and semantic lines AFTER both sets of writes.
async function stageMappedLegacy(ctx:LedgerStageCtx,d:LegacyDocument,day:string,expectedLines:ExpectedLine[]){
  const lines=await Promise.all(expectedLines.map(async l=>({...await mapping(ctx.db,l),currency:l.currency,debit:l.debit,credit:l.credit,reverses_line_id:null})));
  return stageJournal(ctx,{source_type:d.source_type,source_id:d.source_id,posting_kind:d.posting_kind,posting_date:day,currency:d.currency,reversal_of:null,lines});
}
/** تاريخ القيد للفاتورة = تاريخ الفاتورة. لو شهر الفاتورة مقفول، تاريخ القيد بيتزحزح لأول يوم في أول شهر مفتوح
 *  بعد آخر شهر مقفول (نفس قاعدة الترحيل المتأخر في الدفعات والمرتجعات)، وتاريخ الفاتورة نفسه ما بيتغيّرش.
 *  بيرجع التاريخ الأصلي كمان عشان الواجهة تعرض بانر «الفترة مقفولة والقيد اتسجل في أول فترة مفتوحة». */
export async function invoicePostingDay(ctx:{db:D1Database;now:Date},invoiceDate:string):Promise<{day:string;shiftedFrom:string|null}>{
  if(!isIsoDate(invoiceDate))return conflict('invoice date is invalid','field_invalid_format','invoice_date');
  const month=invoiceDate.slice(0,7);
  const last=await ctx.db.prepare('SELECT MAX(period) AS period FROM ledger_effective_period_locks WHERE period>=?1').bind(month).first<{period:string|null}>();
  if(!last?.period)return {day:invoiceDate,shiftedFrom:null};
  const day=nextMonth(last.period+'-01');
  // نفس حد ledger-deferral: مفيش شهر مفتوح جاهز لسه، فالزحزحة مستحيلة ومفيش كتابة.
  if(day>cairoToday(ctx.now))return conflict('شهر '+last.period+' مقفول في الحسابات، وأول فترة مفتوحة بعده بتبدأ '+day
    +'، والتاريخ ده لسه مجاش. القيد مش هيتسجل قبل '+day+'. لو الفاتورة لازم تترحّل دلوقتي، المالك يفتح شهر '+last.period
    +' من شاشة إقفال الفترات.','period_locked','invoice_date');
  return {day,shiftedFrom:invoiceDate};
}
async function invoicePostingDayOf(ctx:LedgerStageCtx,id:string,d:LegacyDocument){
  const own=(await ctx.db.prepare('SELECT invoice_date FROM invoices WHERE id=?1').bind(id).first<{invoice_date:string|null}>())?.invoice_date??null;
  return own===null?postingDate(ctx.db,d.instant):(await invoicePostingDay(ctx,own)).day;
}
export async function stageNewInvoiceLedger(ctx:LedgerStageCtx,id:string,v:{currency:Currency;total:number;subtotal:number;discount_total:number},invoiceDate?:string){
  if(!await sourceEnabled(ctx.db,'invoice'))return conflict('invoice ledger source disabled','invalid_state');
  const instant=ctx.now.toISOString();
  const d:LegacyDocument={source_type:'invoice',source_id:id,posting_kind:'issue',currency:v.currency,instant,amount:v.total,gross:v.subtotal,discount:v.discount_total,valid:1};
  const l=(role_code:string,is_category:number,debit:number,credit:number):ExpectedLine=>({role_code,is_category,debit,credit,currency:v.currency});
  const lines=[l('receivable',0,v.total,0),l('tuition',1,0,v.subtotal)];if(v.discount_total>0)lines.push(l('discount',1,v.discount_total,0));
  // التاريخ الوحيد: تاريخ الفاتورة، وإلا يوم المستند زي قبل كده.
  const {day,shiftedFrom}=await invoicePostingDay(ctx,invoiceDate===undefined?await postingDate(ctx.db,d.instant):invoiceDate);
  const j=await stageMappedLegacy(ctx,d,day,lines);
  return {...j,posting_date:day,shifted_from:shiftedFrom};
}

/** A19: only a human-authorized caller may create deferral evidence; existing ledger state is rechecked in the batch. */
async function stagePaymentLedger(ctx:LedgerStageCtx,d:LegacyDocument,expectedLines:ExpectedLine[],allowDeferral:boolean){
  const original=await postingDate(ctx.db,d.instant),period=original.slice(0,7),locked=await isPeriodLocked(ctx.db,original);
  if(!locked){
    ctx.tx.assert('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM ledger_effective_period_locks WHERE period=?1)',[period]);
    return stageMappedLegacy(ctx,d,original,expectedLines);
  }
  if(!allowDeferral)return conflict('closed payment period requires authorized deferral','period_locked');
  const day=await deferralDay(ctx,original),action=await ctx.db.prepare('SELECT id FROM period_lock_actions WHERE period=?1 ORDER BY version DESC LIMIT 1').bind(period).first<{id:string}>();
  const j=await stageMappedLegacy(ctx,d,day,expectedLines),id=ulid(),at=ctx.now.toISOString(),reason='closed_period_late_receipt';
  ctx.tx.run('INSERT INTO payment_posting_deferrals(id,payment_id,journal_id,original_date,posting_date,reason_code,period_lock_action_id,created_at,created_by) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)',
    [id,d.source_id,j.journal_id,original,day,reason,action?.id??null,at,ctx.tx.actor],{entity:'payment_posting_deferrals',entityId:id,action:'create',after:{payment_id:d.source_id,journal_id:j.journal_id,original_date:original,posting_date:day,reason_code:reason,period_lock_action_id:action?.id??null}});
  return j;
}
export async function stageNewPaymentLedger(ctx:LedgerStageCtx,id:string,v:{currency:Currency;amount:number;paid_at:string;account_id?:string}){
  const d:LegacyDocument={source_type:'payment',source_id:id,posting_kind:'record',currency:v.currency,instant:v.paid_at,amount:v.amount,gross:v.amount,discount:0,valid:1};
  const l=(role_code:string,debit:number,credit:number):ExpectedLine=>({role_code,is_category:0,currency:v.currency,debit,credit});
  return stagePaymentLedger(ctx,d,[{...l('cash',v.amount,0),...(v.account_id!==undefined?{account_id:v.account_id}:{})},l('receivable',0,v.amount)],true);
}

/** R2-06: new unlinked refunds post on their actual recorded Cairo day; only authorized backfill may defer historical ones. */
async function stageRefundLedger(ctx:LedgerStageCtx,d:LegacyDocument,expectedLines:ExpectedLine[],allowDeferral:boolean){
  const original=await postingDate(ctx.db,d.instant),period=original.slice(0,7);
  if(!await isPeriodLocked(ctx.db,original)){
    ctx.tx.assert('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM ledger_effective_period_locks WHERE period=?1)',[period]);
    return stageMappedLegacy(ctx,d,original,expectedLines);
  }
  if(!allowDeferral||expectedLines.some(l=>l.role_code==='family_credit'))return conflict('closed refund period requires authorized legacy deferral');
  const day=await deferralDay(ctx,original),action=await ctx.db.prepare('SELECT id FROM period_lock_actions WHERE period=?1 ORDER BY version DESC LIMIT 1').bind(period).first<{id:string}>();
  const j=await stageMappedLegacy(ctx,d,day,expectedLines),id=ulid(),at=ctx.now.toISOString(),reason='closed_period_late_refund';
  ctx.tx.run('INSERT INTO refund_posting_deferrals(id,refund_id,journal_id,original_date,posting_date,reason_code,period_lock_action_id,created_at,created_by) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)',
    [id,d.source_id,j.journal_id,original,day,reason,action?.id??null,at,ctx.tx.actor],{entity:'refund_posting_deferrals',entityId:id,action:'create',after:{refund_id:d.source_id,journal_id:j.journal_id,original_date:original,posting_date:day,reason_code:reason,period_lock_action_id:action?.id??null}});
  return j;
}
export async function stageNewRefundLedger(ctx:LedgerStageCtx,id:string,v:{currency:Currency;amount:number;payment_id?:string}){
  // M7: the refund leaves the account the original payment went into (default cash when none was chosen).
  const acct=v.payment_id===undefined?null:(await ctx.db.prepare('SELECT account_id FROM payments WHERE id=?1').bind(v.payment_id).first<{account_id:string|null}>())?.account_id??null;
  const d:LegacyDocument={source_type:'refund',source_id:id,posting_kind:'refund',currency:v.currency,instant:ctx.now.toISOString(),amount:v.amount,gross:v.amount,discount:0,valid:1};
  const l=(role_code:string,is_category:number,debit:number,credit:number):ExpectedLine=>({role_code,is_category,currency:v.currency,debit,credit});
  return stageRefundLedger(ctx,d,[l('returns',1,v.amount,0),{...l('cash',0,0,v.amount),...(acct!==null?{account_id:acct}:{})}],false);
}
