// Phase C: confirm and unpaid-only correction. Unconfirmed, owner to confirm; reviewed by ChatGPT only.
import { cairoToday } from '../../shared/time';
import type { Ctx } from './service';
import type { Currency } from '../../contracts/types';
import { conflict,invalid } from './validation';
import { fields,sourceId,ledgerAuth,guardActor,ledgerConflict } from './ledger-common';
import { LIVE_FAMILY_SQL } from './queries';
import { stageDraftInvoiceIssuance,guardReconciledInvoice,invoiceReceipt } from './invoice-issuance';
import { stageNewInvoiceLedger } from './ledger-legacy';
import { stageJournal,isPeriodLocked } from './ledger-posting';
import { draftRow,draftLines,draftInput,discountPolicy,discountDecision,normalizeDraft,guardDraft,history,stageDraft,reason,commitDraft } from './invoice-drafts';

export async function confirmInvoiceDraft(ctx:Ctx,input:unknown){
  const actor=await ledgerAuth(ctx),v=fields(input,['draft_id']),id=sourceId(v.draft_id),d=await draftRow(ctx.db,id);
  if(!d||!await ctx.db.prepare(LIVE_FAMILY_SQL).bind(d.family_id).first())return conflict('draft unavailable','invalid_state');
  if(d.status==='confirmed'&&d.invoice_id)return invoiceReceipt(ctx.db,d.invoice_id);
  if(d.status!=='draft')return conflict('draft unavailable','invalid_state');
  const lines=await draftLines(ctx.db,id),policy=await discountPolicy(ctx,actor),facts=normalizeDraft(draftInput(d,lines),policy.cap_bps,cairoToday(ctx.now)),decision=discountDecision(policy,d);
  if(facts.total!==d.total||facts.discount_total!==d.discount_total||facts.subtotal!==d.subtotal||facts.lines.length!==lines.length||facts.lines.some((l,i)=>Object.keys(l).some(k=>l[k as keyof typeof l]!==lines[i]?.[k as keyof typeof l])))return conflict('draft facts differ','record_changed');
  guardActor(ctx,actor);guardDraft(ctx,d);
  // قرار 5 ديسمبر: تاريخ القيد = تاريخ الفاتورة. الشهر المقفول مش بيرفض الفاتورة — القيد بيتزحزح لأول فترة مفتوحة
  // والواجهة بتعرض بانر، وتاريخ الفاتورة نفسه ما بيتغيّرش (زي أودو 19).
  const r=await stageDraftInvoiceIssuance(ctx,id,{family_id:d.family_id,period_start:d.period_start,period_end:d.period_end,due_date:d.due_date,invoice_date:d.invoice_date,currency:d.currency,subtotal:d.subtotal,discount_total:d.discount_total,total:d.total,idempotency_key:crypto.randomUUID(),lines:lines.map(l=>({subscription_id:l.subscription_id,currency:l.currency,amount:l.amount,discount_amount:l.line_discount+l.invoice_discount}))});
  const ledger=await stageNewInvoiceLedger(ctx,r.invoice_id,d,d.invoice_date);
  history(ctx,id,2,'confirmed',r.invoice_id,null,decision);
  try{await commitDraft(ctx);}catch(e){
    if(!ledgerConflict(e)&&!/billing_draft_conflict/i.test(String(e)))throw e;
    const winner=await draftRow(ctx.db,id);
    if(winner?.status==='confirmed'&&winner.invoice_id){await ledgerAuth(ctx);if(!await ctx.db.prepare(LIVE_FAMILY_SQL).bind(winner.family_id).first())return conflict('draft unavailable','invalid_state');return invoiceReceipt(ctx.db,winner.invoice_id);}
    return conflict('invoice confirmation conflicts with existing records','record_changed');
  }
  return {invoice_id:r.invoice_id,posting_date:ledger.posting_date,shifted_from:ledger.shifted_from};
}
interface PostedLine{id:string;account_id:string;category_version_id:string|null;currency:Currency;debit:number;credit:number}
const UNPAID="SELECT 1 FROM invoices i WHERE i.id=?1 AND i.family_id=?2 AND i.status='open' AND i.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM payment_allocations a WHERE a.invoice_id=i.id AND NOT EXISTS(SELECT 1 FROM payment_reversals r JOIN payment_reversal_receipts s ON s.id=r.id WHERE r.payment_id=a.payment_id))";
const OPEN_STATES="SELECT 1 FROM invoices i WHERE i.id=?1 AND i.family_id=?2 AND i.status IN ('open','partial','paid') AND i.deleted_at IS NULL";
// Gemini 34: فاتورة اتغطى جزء منها من رصيد الأسرة أو اتخصمت بإشعار دائن ممنوع تتلغي من هنا — الإلغاء بيسيب الرصيد/الإشعار
// معلق على فاتورة ملغاة والأسرة بتخسر حقها. الحارس على وجود السجلات نفسها، مش على الحالة ولا على شكل after.
const CREDIT_CLEAR="SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM credit_applications a WHERE a.invoice_id=?1) AND NOT EXISTS(SELECT 1 FROM credit_notes n JOIN credit_note_history h ON h.note_id=n.id WHERE n.invoice_id=?1 AND h.status='confirmed')";
/** after: payment ids reversed in this same transaction; any other live allocation still blocks the void. */
function unpaidGuard(inv:string,fam:string,after?:string[]):{sql:string;args:string[]}{
  if(!after)return {sql:UNPAID,args:[inv,fam]};
  const ph=after.map((_,i)=>'?'+(i+3)).join(',')||"''";
  return {sql:OPEN_STATES+" AND NOT EXISTS(SELECT 1 FROM payment_allocations a WHERE a.invoice_id=i.id AND a.deleted_at IS NULL AND a.payment_id NOT IN ("+ph+") AND NOT EXISTS(SELECT 1 FROM payment_reversals r JOIN payment_reversal_receipts s ON s.id=r.id WHERE r.payment_id=a.payment_id))",args:[inv,fam,...after]};
}
async function correct(ctx:Ctx,input:unknown,copy:boolean,after?:string[],extra?:{sql:string;args:unknown[]}[]){
  const keys=['draft_id','reason_code'];if(input&&typeof input==='object'&&!Array.isArray(input)&&Object.prototype.hasOwnProperty.call(input,'reason_text'))keys.push('reason_text');
  const actor=await ledgerAuth(ctx,false,!!after),v=fields(input,keys),id=sourceId(v.draft_id),why=reason(v.reason_code),d=await draftRow(ctx.db,id);
  const reasonText=v.reason_text===null||v.reason_text===undefined?null:v.reason_text;
  if(reasonText!==null&&(typeof reasonText!=='string'||reasonText.trim()!==reasonText||reasonText.length<3||reasonText.length>300||/[\x00-\x1f\x7f]/.test(reasonText)))return invalid('invalid reason text');
  if(!d||d.status!=='confirmed'||!d.invoice_id)return conflict('confirmed draft unavailable','invalid_state');
  if(!await ctx.db.prepare(CREDIT_CLEAR).bind(d.invoice_id).first())return conflict('invoice has credit applied or a credit note','invalid_state');
  if(!await ctx.db.prepare(LIVE_FAMILY_SQL).bind(d.family_id).first()||!await ctx.db.prepare(unpaidGuard(d.invoice_id,d.family_id,after).sql).bind(...unpaidGuard(d.invoice_id,d.family_id,after).args).first())return conflict('invoice has a linked payment or is unavailable','invalid_state');
  await guardReconciledInvoice(ctx,d.invoice_id,true);
  const original=await ctx.db.prepare("SELECT id,currency,posting_date FROM journal_entries WHERE source_type='invoice' AND source_id=?1 AND posting_kind='issue' AND status='posted'").bind(d.invoice_id).first<{id:string;currency:Currency;posting_date:string}>();
  if(!original||await isPeriodLocked(ctx.db,original.posting_date))return conflict('original accounting period locked or missing','period_locked');
  const day=cairoToday(ctx.now);if(await isPeriodLocked(ctx.db,day))return conflict('correction accounting period locked','period_locked');
  const old=(await ctx.db.prepare('SELECT id,account_id,category_version_id,currency,debit,credit FROM journal_lines WHERE entry_id=?1 ORDER BY id').bind(original.id).all<PostedLine>()).results;
  const policy=copy?await discountPolicy(ctx,actor):null;
  const next=policy?normalizeDraft(draftInput(d,await draftLines(ctx.db,id)),policy.cap_bps,cairoToday(ctx.now)):null;
  guardActor(ctx,actor);guardDraft(ctx,d);ctx.tx.assert(LIVE_FAMILY_SQL,[d.family_id]);{const g=unpaidGuard(d.invoice_id,d.family_id,after);ctx.tx.assert(g.sql,g.args);}ctx.tx.assert(CREDIT_CLEAR,[d.invoice_id]);
  ctx.tx.assert("SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM ledger_effective_period_locks WHERE period=?1)",[original.posting_date.slice(0,7)]);
  await stageJournal(ctx,{source_type:'journal_reversal',source_id:original.id,posting_kind:'reverse',posting_date:day,currency:original.currency,reversal_of:original.id,lines:old.map(l=>({account_id:l.account_id,category_version_id:l.category_version_id,currency:l.currency,debit:l.credit,credit:l.debit,reverses_line_id:l.id}))});
  history(ctx,id,3,copy?'returned':'voided',null,why);
  if(extra)for(const a of extra)ctx.tx.assert(a.sql,a.args);
  ctx.tx.run(after?"UPDATE invoices SET status='void',updated_at=?2 WHERE id=?1 AND status IN ('open','partial','paid')":"UPDATE invoices SET status='void',updated_at=?2 WHERE id=?1 AND status='open'",[d.invoice_id,ctx.now.toISOString()],{entity:'invoices',entityId:d.invoice_id,action:copy?'return_to_draft':'void',before:{status:'open'},after:reasonText===null?{status:'void',reason_code:why}:{status:'void',reason_code:why,reason_text:reasonText}});
  // قرار محاسبي 4 Dec 2026 (كودكس + ChatGPT + دوت، إجماع 3/3): عند الإرجاع لمسودة وإعادة الإصدار، البديلة بتاخد **رقم جديد**
  // من المسلسل، والأصلية بتتحفظ كمسودة ملغاة برقمها القديم كمرجع للنسخة الملغاة. السبب: كل مستند صادر له رقم فريد للتتبع
  // والتدقيق، ومفيش رقمين مستندين مختلفين بنفس الرقم في أي حالة. (بدل سلوك «نفس الرقم للمشرف» القديم.)
  const origRef=next?((await ctx.db.prepare('SELECT reference FROM invoices WHERE id=?1').bind(d.invoice_id).first<{reference:string|null}>())?.reference??null):null; // مرجع الأصل للسجل فقط — مبيتورّثش للبديلة
  // بلا مرجع موروث: stageInvoiceRows بتدّي البديلة الرقم التالي من المسلسل وقت تأكيدها.
  const replacement=next&&policy?await stageDraft(ctx,next,policy,d):null;
  // سجل التغييرات (رِلي المنسق 7:13 م): reissue على الفاتورة الأصلية بيربطها بالمسودة البديلة — من غيره الشاشة كانت هتعرض الإلغاء والرجوع صف متماثل وإعادة الإصدار لاشيء.
  if(replacement)ctx.tx.audit({entity:'invoices',entityId:d.invoice_id,action:'reissue',after:{draft_id:replacement.draft_id,reference:origRef,reason_code:why,...(reasonText===null?{}:{reason_text:reasonText})}});
  await commitDraft(ctx);
  return {invoice_id:d.invoice_id,draft_id:replacement?.draft_id??null};
}
export const voidConfirmedInvoice=(ctx:Ctx,input:unknown,after?:string[])=>correct(ctx,input,false,after);
export const returnInvoiceToDraft=(ctx:Ctx,input:unknown,extra?:{sql:string;args:unknown[]}[])=>correct(ctx,input,true,undefined,extra);
export const reissueInvoice=returnInvoiceToDraft; // reissue creates a replacement draft; confirmation is separate explicit action.
export async function readConfirmedInvoicePayments(ctx:Ctx,input:unknown){
  await ledgerAuth(ctx);const id=sourceId(input);
  const invoice=await ctx.db.prepare('SELECT id,currency,total,status FROM invoices WHERE id=?1 AND deleted_at IS NULL').bind(id).first();
  if(!invoice)return conflict('invoice unavailable','invalid_state');
  const payments=(await ctx.db.prepare("SELECT p.id AS payment_id,p.amount,p.currency,p.paid_at,a.id AS allocation_id,a.amount AS allocated_amount,CASE WHEN s.id IS NULL THEN a.amount ELSE 0 END AS effective_allocated_amount,s.id AS reversal_id,CASE WHEN s.id IS NULL THEN NULL ELSE r.mode END AS reversal_mode FROM payment_allocations a JOIN payments p ON p.id=a.payment_id LEFT JOIN payment_reversals r ON r.payment_id=p.id LEFT JOIN payment_reversal_receipts s ON s.id=r.id WHERE a.invoice_id=?1 AND a.deleted_at IS NULL AND p.deleted_at IS NULL AND p.kind='payment' ORDER BY a.id LIMIT 501").bind(id).all()).results;
  if(payments.length>500)return conflict('invoice payment detail limit 500 exceeded','too_many_matches');
  return {invoice,payments};
}
