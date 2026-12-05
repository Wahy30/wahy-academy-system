// Phase B: read-only reconciliation and one-document bounded backfill. Unconfirmed, owner to confirm.
import type { Ctx } from './service';
import { CURRENCIES,type Currency } from '../../contracts/types';
import { invalid,conflict } from './validation';
import { fields,sourceId,ledgerAuth,guardActor,ledgerConflict,paymentIdFrom } from './ledger-common';
import { LEGACY_SOURCE_LABEL,legacyType,sourceEnabled,sourceIssues,stageLegacy,type LegacyIssue } from './ledger-legacy';
import { ledgerSourceOff } from '../../shared/reason-text';
import { backfillAdSpend } from './ad-spend-ledger';

// D1's compound SELECT limit: do not UNION these views in SQL.
export const RECONCILIATION_VIEWS=["ledger_legacy_issues","ledger_credit_note_issues","ledger_payment_reversal_issues","ledger_payment_reversal_original_issues","ledger_credit_application_issues","ledger_credit_ledger_issues","ledger_ad_spend_issues","ledger_ad_spend_observation_issues","ledger_expense_issues","ledger_expense_payment_issues","ledger_payroll_accrual_issues","ledger_payroll_payment_issues","refund_cancellation_issues"] as const;
const ISSUE_CODES=['invalid_source','missing','duplicate','orphan','amount_mismatch','unposted_draft','unsupported_source','cancellation_without_receipt','receipt_without_restore','restore_without_receipt'] as const;
const encoder=new TextEncoder();
function binaryCompare(a:string,b:string){
  if(a===b)return 0;
  const x=encoder.encode(a),y=encoder.encode(b);
  for(let i=0;i<Math.min(x.length,y.length);i++){const d=x[i]!-y[i]!;if(d)return d;}
  return x.length-y.length;
}
function cursor(v:unknown):LegacyIssue{
  const c=fields(v,['source_type','source_id','issue']);
  if(typeof c.source_type!=='string'||!/^[a-z0-9_]{1,64}$/.test(c.source_type)||typeof c.source_id!=='string'||c.source_id.length>256||!ISSUE_CODES.includes(c.issue as LegacyIssue['issue']))return invalid('invalid reconciliation cursor');
  return {source_type:c.source_type,source_id:c.source_id,issue:c.issue as LegacyIssue['issue']};
}
/** All documents, even disabled/historical/done events; no mutation and no data outside opaque IDs/reason codes.
 * Cursor is a live view, not a stable snapshot across requests. Re-run from start before closure.
 */
export async function reconcileLedger(ctx:Ctx,input:unknown){
  await ledgerAuth(ctx,false,false,true);const v=fields(input,['limit','after']),limit=v.limit,after=v.after===null?null:cursor(v.after);
  if(typeof limit!=='number'||!Number.isSafeInteger(limit)||limit<1||limit>100)return invalid('reconciliation limit must be 1–100');
  // أداء: كل الـviews في batch واحد (رحلة D1 واحدة) بدل ١٣ رحلة — نفس النتيجة ونفس الترتيب.
  const pages=(await ctx.db.batch(RECONCILIATION_VIEWS.map(view=>ctx.db.prepare(`SELECT source_type,COALESCE(source_id,'') AS source_id,issue FROM ${view}
    WHERE (?1 IS NULL OR (source_type,COALESCE(source_id,''),issue)>(?1,?2,?3)) ORDER BY source_type,COALESCE(source_id,''),issue LIMIT ?4`).bind(after?.source_type??null,after?.source_id??null,after?.issue??null,limit+1)))).map(r=>(r.results??[]) as LegacyIssue[]);
  const page=pages.flat().sort((a,b)=>binaryCompare(a.source_type,b.source_type)||binaryCompare(a.source_id,b.source_id)||binaryCompare(a.issue,b.issue));
  const issues=page.slice(0,limit);
  return {issues,next_cursor:page.length>limit?issues[issues.length-1]!:null};
}
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Advisory all-time health counts, not a replacement for reconciliation or period close.
// Count posted journals individually; count live payments and cumulative same-currency over-refunds per payment.
// No observed journal/payment rows for a currency means unknown; SUM over no rows returns null.
// Count each live payment with a mismatched linked refund once, attributed to the payment currency; no FX or amount comparison.
export async function readLedgerHealth(ctx:Ctx){
  await ledgerAuth(ctx);
  type Counts={currency:Currency;unbalanced_journal_entries:number|null;payments_without_allocation:number|null;payments_with_excess_refunds:number|null;payments_with_currency_mismatched_refunds:number|null};
  const rows=(await ctx.db.prepare(`SELECT c.currency,
    (SELECT SUM(CASE WHEN EXISTS(SELECT 1 FROM journal_lines l WHERE l.entry_id=j.id AND l.currency<>j.currency)
      OR NOT EXISTS(SELECT 1 FROM journal_lines l WHERE l.entry_id=j.id AND l.currency=j.currency GROUP BY l.currency HAVING SUM(l.debit)=SUM(l.credit) AND SUM(l.debit)>0) THEN 1 ELSE 0 END)
      FROM journal_entries j WHERE j.currency=c.currency AND j.status='posted') AS unbalanced_journal_entries,
    (SELECT SUM(CASE WHEN NOT EXISTS(SELECT 1 FROM payment_allocations a WHERE a.payment_id=p.id AND a.currency=p.currency AND a.deleted_at IS NULL) THEN 1 ELSE 0 END)
      FROM payments p WHERE p.currency=c.currency AND p.kind='payment' AND p.deleted_at IS NULL) AS payments_without_allocation,
    (SELECT SUM(CASE WHEN (SELECT SUM(r.amount) FROM refunds r WHERE r.payment_id=p.id AND r.currency=p.currency AND (NOT EXISTS(SELECT 1 FROM refund_cancellation_receipts x WHERE x.refund_id=r.id) OR (r.credit_lot_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM credit_lot_restores z WHERE z.refund_id=r.id))))>p.amount THEN 1 ELSE 0 END)
      FROM payments p WHERE p.currency=c.currency AND p.kind='payment' AND p.deleted_at IS NULL) AS payments_with_excess_refunds,
    (SELECT SUM(CASE WHEN EXISTS(SELECT 1 FROM refunds r WHERE r.payment_id=p.id AND r.currency<>p.currency AND (NOT EXISTS(SELECT 1 FROM refund_cancellation_receipts x WHERE x.refund_id=r.id) OR (r.credit_lot_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM credit_lot_restores z WHERE z.refund_id=r.id)))) THEN 1 ELSE 0 END)
      FROM payments p WHERE p.currency=c.currency AND p.kind='payment' AND p.deleted_at IS NULL) AS payments_with_currency_mismatched_refunds
    FROM (${CURRENCIES.map((_,i)=>'SELECT ?'+(i+1)+' AS currency').join(' UNION ALL ')}) c`).bind(...CURRENCIES).all<Counts>()).results;
  return {by_currency:Object.fromEntries(CURRENCIES.map(currency=>{
    const row=rows.find(r=>r.currency===currency);
    return [currency,{unbalanced_journal_entries:row?.unbalanced_journal_entries??null,payments_without_allocation:row?.payments_without_allocation??null,payments_with_excess_refunds:row?.payments_with_excess_refunds??null,payments_with_currency_mismatched_refunds:row?.payments_with_currency_mismatched_refunds??null}];
  }))};
}

/** Retry one exact authoritative document, not arbitrary journal facts. No auto-repair of drift,
 * duplicates, orphans or unsupported legacy refund payments. A19 permits a human-authorized
 * missing payment or unlinked historical refund to be explicitly deferred; other closed sources remain blocked. Caller loops missing IDs.
 */
export async function backfillLedgerSource(ctx:Ctx,input:unknown,why?:{reason:string;owner:boolean}){
  const actor=await ledgerAuth(ctx,why?.owner===true),v=fields(input,['source_type','source_id']),type=legacyType(v.source_type),id=sourceId(v.source_id);
  if(!await sourceEnabled(ctx.db,type))return conflict(ledgerSourceOff(LEGACY_SOURCE_LABEL[type]??'اليومية'),'ledger_source_switched_off');
  guardActor(ctx,actor);
  const result=await stageLegacy(ctx,type,id,undefined,true);
  if(ctx.tx.pending===0)return result;
  if(why)ctx.tx.run('UPDATE payments SET updated_at=updated_at WHERE id=?1',[id],{entity:'ledger_backfill',entityId:id,action:'create',after:{source_type:type,reason:why.reason}});
  try{await ctx.tx.commit();}catch(e){
    if(!ledgerConflict(e)&&!/billing_(payment|refund)_deferral_conflict/i.test(String(e)))throw e;
    if((await sourceIssues(ctx.db,type,id)).length===0){
      await ledgerAuth(ctx);if(!await sourceEnabled(ctx.db,type))return conflict(ledgerSourceOff(LEGACY_SOURCE_LABEL[type]??'اليومية'),'ledger_source_switched_off');
      // A concurrent exact posting won. The immutable posted row is validated by stageLegacy's read-only replay path.
      return stageLegacy(ctx,type,id);
    }
    return conflict('القيد مش هيتسجل: فيه سجلات متعارضة على نفس المستند. راجع «المطابقة الشهرية» في «الأرصدة والتحويلات» وصلّح الفرق، وبعدها جرّب ترحيل القيد تاني.');
  }
  return result;
}

/** QA-I28: owner-or-admin (accountant decision Q5), audited action that posts the ledger entry a payment (or refund/invoice) is missing, for example because its source was OFF when it was recorded. Same checks as the automatic backfill; a reason is required. */
export async function postMissingJournal(ctx:Ctx,input:unknown){
  const v=fields(input,['source_type','source_id','reason']);
  if(typeof v.reason!=='string'||v.reason.trim().length<3||v.reason.length>500)return invalid('reason of 3 to 500 characters required');
  if(v.source_type==='payment')return backfillLedgerSource(ctx,{source_type:v.source_type,source_id:await paymentIdFrom(ctx,v.source_id,'source_id')},{reason:v.reason.trim(),owner:false});
  if(v.source_type==='ad_spend')return backfillAdSpend(ctx,v.source_id,{reason:v.reason.trim()});
  return invalid('only payments and ad spend can be posted this way');
}
