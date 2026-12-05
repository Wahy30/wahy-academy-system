import { familyNames } from '../families/queries';
// Sales invoice routes INV-01..06 (docs/CLAUDE-CODE-API-REQUESTS.md §3). Pilot only, owner unconfirmed; fictional data in tests.
// Thin adapters over invoice-drafts/invoice-lifecycle: no SQL money logic here, no issueInvoice, no generic journal posting.
import { ApiError } from '../../contracts/api';
import { scopeFor } from '../../contracts/permissions';
import type { Role } from '../../contracts/types';
import type { Ctx } from './service';
import { LIVE_FAMILY_SQL } from './queries';
import { conflict, sha256 } from './validation';
import { cairoToday } from '../../shared/time';
import { correctionKey } from './correction-common';
import { ledgerAuth, guardActor } from './ledger-common';
import { draftRow, draftLines, discountPolicy, enforceCap, normalizeDraft, stageDraft, commitDraft, reviseInvoiceDraft, cancelInvoiceDraft, type DraftFacts, type DraftRow } from './invoice-drafts';
import { confirmInvoiceDraft, returnInvoiceToDraft } from './invoice-lifecycle';
import { body, bindId, notFound, readShim } from './finance-auth';
import { readConfigs } from '../../config/read';
import { siblingPolicyFrom } from '../../shared/sibling-discount';

const actorArgs = (ctx: Ctx) => { const p = ctx.auth.principal; if (p.kind !== 'user') throw new ApiError('forbidden', 'ledger administration required'); return [p.userId, p.role]; };
export async function invoicePolicy(ctx: Ctx) {
  const p = await discountPolicy(readShim(ctx), actorArgs(ctx));
  const c = await readConfigs(ctx.db, ['finance.sibling_discount_mode', 'finance.sibling_discount_bps', 'finance.sibling_discount_fixed_usd', 'finance.sibling_discount_fixed_egp', 'finance.sibling_discount_scope']);
  const sibling = siblingPolicyFrom({ mode: c['finance.sibling_discount_mode'], bps: c['finance.sibling_discount_bps'], usd: c['finance.sibling_discount_fixed_usd'], egp: c['finance.sibling_discount_fixed_egp'], scope: c['finance.sibling_discount_scope'] });
  return { actor_role: p.actor_role, cap_bps: p.cap_bps, standard_cap_bps: p.standard_cap_bps, sibling };
}
/** Scoped missing = 404 without revealing whether a non-live family's draft exists. */
async function liveDraft(ctx: Ctx, id: string): Promise<DraftRow> {
  const d = await draftRow(ctx.db, id);
  if (!d || !await ctx.db.prepare(LIVE_FAMILY_SQL).bind(d.family_id).first()) return notFound('draft unavailable','invalid_state');
  return d;
}
/** المسودات المفتوحة (آخر حالة = draft) لقايمة الفواتير. بتتعد برا الإجماليات والأعمار. أحدث ٢٠٠. المسودة البديلة بتحمل مرجع فاتورتها الأصلية (0137) ومرجعها origin_invoice_id عشان الشاشة توصّلها. */
export async function listOpenDrafts(ctx: Ctx) {
  const rows = (await ctx.db.prepare(`SELECT d.id,d.family_id,d.reference,(SELECT c2.invoice_id FROM invoice_draft_history c2 JOIN invoice_drafts d2 ON d2.id=c2.draft_id WHERE c2.status='confirmed' AND d2.root_id=d.root_id ORDER BY c2.created_at ASC,c2.id ASC LIMIT 1) AS origin_invoice_id,(SELECT 1 FROM invoice_draft_history hr JOIN invoice_drafts dr ON dr.id=hr.draft_id WHERE hr.status='returned' AND dr.root_id=d.root_id LIMIT 1) AS was_returned,d.period_start,d.period_end,d.due_date,d.currency,d.total,d.created_at FROM invoice_drafts d JOIN invoice_draft_state s ON s.draft_id=d.id WHERE s.status='draft' ORDER BY d.id DESC LIMIT 200`).all<{ id: string; family_id: string; reference: string | null; origin_invoice_id: string | null; was_returned: number | null; period_start: string; period_end: string; due_date: string; currency: string; total: number; created_at: string }>()).results;
  const names = await familyNames(ctx.db, rows.map((r) => r.family_id));
  // قرار محاسبي 4 Dec 2026: البديلة مبقتش بتحمل مرجع الأصل، فـ«مرجوعة من فاتورة» بتتحدد من سجل السلسلة نفسها مش من المرجع.
  return { rows: rows.map((r) => ({ ...r, status: 'draft' as const, returned: r.was_returned === 1, family_name: names.get(r.family_id) ?? null })) };
}
export async function readDraftView(ctx: Ctx, id: string) {
  const d = await liveDraft(ctx, id), lines = await draftLines(ctx.db, id);
  const origin = (await ctx.db.prepare(`SELECT c2.invoice_id AS id FROM invoice_draft_history c2 JOIN invoice_drafts d2 ON d2.id=c2.draft_id WHERE c2.status='confirmed' AND d2.root_id=?1 ORDER BY c2.created_at ASC,c2.id ASC LIMIT 1`).bind(d.root_id).first<{ id: string }>())?.id ?? null;
  // البديلة بقت بلا رقم (قرار 4 Dec)، فبوابة المرجع كانت بتخفي زر «الأصلية الملغاة» في المسودة البديلة — بنربط بالسلسلة على طول.
  return {
    id: d.id, status: d.status, version: d.version, invoice_id: d.invoice_id ?? null, reference: d.reference ?? null, origin_invoice_id: origin, standard_cap_bps: d.standard_cap_bps ?? null, owner_override: d.owner_override ?? null,
    family_id: d.family_id, period_start: d.period_start, period_end: d.period_end, due_date: d.due_date, currency: d.currency,
    subtotal: d.subtotal, discount_mode: d.discount_mode, discount_value: d.discount_value, invoice_discount: d.invoice_discount, discount_total: d.discount_total, total: d.total, cap_bps: d.cap_bps,
    lines: lines.map((l) => ({ subscription_id: l.subscription_id, currency: l.currency, amount: l.amount, discount_mode: l.discount_mode, discount_value: l.discount_value, line_discount: l.line_discount, invoice_discount: l.invoice_discount })),
  };
}
const fingerprint = (f: DraftFacts) => sha256(JSON.stringify([f.family_id, f.period_start, f.period_end, f.due_date, f.currency, f.discount_mode, f.discount_value, f.lines.map((l) => [l.subscription_id, l.currency, l.amount, l.discount_mode, l.discount_value])]));
const requestByKey = (db: D1Database, key: string) => db.prepare('SELECT draft_id,request_hash,created_by FROM invoice_draft_requests WHERE key_hash=?1').bind(key).first<{ draft_id: string; request_hash: string; created_by: string }>();
async function replay(ctx: Ctx, key: string, hash: string) {
  const old = await requestByKey(ctx.db, key); if (!old) return null;
  if (old.request_hash !== hash || old.created_by !== ctx.tx.actor) return conflict('invoice draft replay differs','record_changed');
  await liveDraft(ctx, old.draft_id); // I03: a replay never acknowledges a draft whose family is no longer live
  return { draft_id: old.draft_id };
}
/** INV-02 with a durable UUIDv4 request key (addendum 2): key hash + normalized facts hash + actor; draft/history/request row in one batch. */
export async function createDraftIdempotent(ctx: Ctx, input: unknown) {
  const { idempotency_key, ...draft } = body(input), key = await correctionKey('invoice_draft', idempotency_key);
  // Fingerprint independent of the live cap so a replay after a cap change still resolves to the original acknowledgement.
  const hash = await fingerprint(normalizeDraft(draft, 10000, cairoToday(ctx.now)));
  const old = await replay(ctx, key, hash); if (old) return old;
  const actor = await ledgerAuth(ctx), policy = await discountPolicy(ctx, actor), facts = normalizeDraft(draft, policy.cap_bps, cairoToday(ctx.now));
  guardActor(ctx, actor);
  const r = await stageDraft(ctx, facts, policy);
  ctx.tx.run('INSERT INTO invoice_draft_requests(key_hash,draft_id,request_hash,created_by,created_at) VALUES(?1,?2,?3,?4,?5)', [key, r.draft_id, hash, ctx.tx.actor, ctx.now.toISOString()],
    { entity: 'invoice_draft_requests', entityId: r.draft_id, action: 'create', after: { draft_id: r.draft_id } });
  try { await commitDraft(ctx); } catch (e) {
    if (!(e instanceof ApiError && e.code === 'conflict')) throw e;
    const winner = await replay(ctx, key, hash); if (winner) { await ledgerAuth(ctx); return winner; }
    throw e;
  }
  return { draft_id: r.draft_id };
}
/** B01/I02 (technical decision, owner unconfirmed): only the owner may revise, cancel or confirm an owner-override draft; null metadata fails closed. */
function ownerOverrideGuard(ctx: Ctx, d: DraftRow) {
  if (d.status === 'draft' && actorArgs(ctx)[1] !== 'owner' && d.owner_override !== 0) throw new ApiError('forbidden', 'owner override confirmation required');
}
export async function reviseDraft(ctx: Ctx, id: string, input: unknown) {
  const v = bindId(body(input), 'draft_id', id, false), d = await liveDraft(ctx, id);ownerOverrideGuard(ctx, d);
  return { draft_id: (await reviseInvoiceDraft(ctx, v)).draft_id };
}
export async function cancelDraft(ctx: Ctx, id: string, input: unknown) {
  const v = bindId(body(input), 'draft_id', id, false), d = await liveDraft(ctx, id);ownerOverrideGuard(ctx, d);
  ctx.tx.assert(LIVE_FAMILY_SQL, [d.family_id]); // I04: family liveness re-checked inside the cancel batch
  return { draft_id: (await cancelInvoiceDraft(ctx, v)).draft_id };
}
/** INV-06: confirmInvoiceDraft only. I01: the confirming actor's cap is checked first (400), then the owner-override rule (403). */
export async function confirmDraft(ctx: Ctx, id: string, input: unknown) {
  const v = bindId(body(input), 'draft_id', id, false), d = await liveDraft(ctx, id);
  if (d.status === 'draft') { const policy = await discountPolicy(readShim(ctx), actorArgs(ctx));enforceCap(d.discount_total, d.subtotal, policy.cap_bps);ownerOverrideGuard(ctx, d); }
  // تاريخ القيد = تاريخ الفاتورة، والزحزحة (لو الشهر مقفول) بترجع للواجهة عشان تعرض بانر.
  const r = await confirmInvoiceDraft(ctx, v);
  return { invoice_id: r.invoice_id, posting_date: r.posting_date, shifted_from: r.shifted_from };
}

/**
 * Owner-only void of a confirmed invoice. Money handling (owner-visible decision, stricter default):
 *  - an invoice with no payment: the issue journal entry is reversed, the invoice becomes 'void' (lifecycle batch, audited);
 *  - an invoice with payments: every linked payment is first reversed with the existing payment-reversal path, mode 'to_credit'
 *    (the cash stays with the family as credit, nothing is paid out), each with its own journal reversal and audit rows; then the invoice is voided.
 *    A payment that also covers another invoice is refused (409) because reversing it would change that invoice too.
 *    All reversals and the void are staged in ONE transaction (one batch): if any step is rejected, nothing is written.
 * Needs reversal_reason (8+ chars) only when payments exist. The payment recorder cannot reverse their own payment (existing control), the call then fails with 403 before anything changes for that payment.
 */
/** Owner-only return of an issued invoice to a draft — owner decision relayed by the coordinator, 3 Dec 2026:
 *  the supervisor sees ONE invoice keeping its number: issued → draft → edited → issued again with the same reference.
 *  Internally the issue journal is reversed (append-only ledger), the issued row is voided, and the editable draft
 *  is the replacement on the same draft root created by the existing lifecycle path. The pre-return image keeps
 *  showing the original amounts because the voided row is immutable.
 *  Hard blocks, each with the real reason and the supervisor's fix step (owner error-message rule, 3 Dec 2026):
 *  any live payment allocation, applied credit, confirmed credit note, pending payment request, live PayPal link,
 *  locked original or reversal month. Repeating the same call after success reopens the same replacement draft. */
/** رسائل حراسة الإرجاع لمسودة — مصدر واحد يستخدمه التنفيذ وصفحة الفاتورة، عشان الأهلية المعروضة تطابق اللي بيحصل فعلًا. */
export const RETURN_GUARD_MESSAGES = {
  payment: 'مش هينفع ترجع الفاتورة لمسودة لأن عليها دفعة سارية. اعكس الدفعة الأول من «المدينون المتأخرون» ← «عكس دفعة» بموظف مخوّل (بترجع رصيد للأسرة)، وبعدها ارجع الفاتورة لمسودة.',
  creditApplied: 'مينفعش تلغي الفاتورة أو ترجعها لمسودة، لأن اتطبق عليها رصيد من الأسرة. عكس تطبيق الرصيد مش متاح حاليًا.',
  creditNote: 'مش هينفع ترجع الفاتورة لمسودة لأن عليها إشعار دائن مؤكد. التصحيح في الحالة دي بيتعمل بمسار التصحيحات من شاشة التصحيحات.',
  paymentLink: 'مش هينفع ترجع الفاتورة لمسودة لأن في لينك دفع شغّال عليها. افتح كارت الأسرة، وفي قسم «روابط الدفع» اضغط «إلغاء» على اللينك، وبعدها ارجع الفاتورة لمسودة. ولو اللينك واقف على «بيتلغي…» اضغط «إعادة محاولة الإلغاء»، ولو فضل واقف المالك أو أمين الحسابات يقدر «ينهيه يدويًا» من نفس القسم.',
  pendingRequest: 'مش هينفع ترجع الفاتورة لمسودة لأن في طلب دفع معلق عليها. اعتمد الطلب أو ارفضه الأول من شاشة طلبات الدفع، وبعدها تقدر ترجعها.',
  lockedPeriod: 'مش هينفع ترجع الفاتورة لمسودة لأن شهر إصدارها اتقفل محاسبيًا. التعديل في الحالة دي بيتعمل بمسار التصحيح المحاسبي من شاشة التصحيحات.',
} as const;

/** ترتيب حراسات الإرجاع لمسودة — مصدر واحد: التنفيذ وصفحة الفاتورة بيقيّموه بنفس الترتيب، فاللي الشاشة بتطلبه أولًا هو اللي السيرفر هيرفض بسببه أولًا (DEF-2). */
export const RETURN_GUARDS: readonly { key: keyof typeof RETURN_GUARD_MESSAGES; sql: string }[] = [
  { key: 'payment', sql: "SELECT 1 FROM payment_allocations a WHERE a.invoice_id=?1 AND a.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM payment_reversals r JOIN payment_reversal_receipts s ON s.id=r.id WHERE r.payment_id=a.payment_id) LIMIT 1" },
  { key: 'creditApplied', sql: 'SELECT 1 FROM credit_applications WHERE invoice_id=?1 LIMIT 1' },
  { key: 'creditNote', sql: "SELECT 1 FROM credit_notes n JOIN credit_note_history x ON x.note_id=n.id WHERE n.invoice_id=?1 AND x.status='confirmed' LIMIT 1" },
  { key: 'paymentLink', sql: "SELECT 1 FROM payment_links WHERE invoice_id=?1 AND status IN ('creating','open','cancelling') AND deleted_at IS NULL LIMIT 1" },
  { key: 'pendingRequest', sql: "SELECT 1 FROM payment_request_allocations a JOIN payment_requests q ON q.id=a.request_id AND q.currency=a.currency WHERE a.invoice_id=?1 AND a.deleted_at IS NULL AND q.status='pending' LIMIT 1" },
];
/** أول حارس واقع بالترتيب الموحد (نص عربي)، أو null لو مفيش. */
export async function firstReturnGuard(db: D1Database, invoiceId: string): Promise<string | null> {
  for (const g of RETURN_GUARDS) if (await db.prepare(g.sql).bind(invoiceId).first()) return RETURN_GUARD_MESSAGES[g.key];
  return null;
}

export async function returnToDraft(ctx: Ctx, invoiceId: string, input: unknown) {
  // قرار المنسق (رِلي 6:31 م): الإرجاع لمسودة للمالك أو أمين الحسابات، مش المالك بس — الحراسات والسبب الإجباري والتدقيق بيمنعوا سوء الاستخدام.
  const role = actorArgs(ctx)[1];
  if (role !== 'owner' && role !== 'admin') throw new ApiError('forbidden', 'الإرجاع لمسودة للمالك أو أمين الحسابات بس.');
  const v = body(input), why = v.reason;
  if (typeof why !== 'string' || why.trim() !== why || why.length < 3 || why.length > 300) throw new ApiError('validation', 'لازم تكتب سبب الإرجاع (من ٣ حروف لـ٣٠٠ حرف). السبب هيظهر في سجل التغييرات.');
  const h = await ctx.db.prepare("SELECT draft_id FROM invoice_draft_history WHERE invoice_id=?1 AND status='confirmed'").bind(invoiceId).first<{ draft_id: string }>();
  // replay أولًا: صف returned مش شايل invoice_id فبيتلاقى من خلال المسودة المؤكدة؛ وفاتورة اترجعت قبل كده بتفتح نفس المسودة البديلة بدل ما تفشل — حتى لو حالتها void دلوقتي.
  if (h) {
    const ret = await ctx.db.prepare("SELECT 1 AS x FROM invoice_draft_history WHERE draft_id=?1 AND status='returned'").bind(h.draft_id).first();
    if (ret) {
      const next = await ctx.db.prepare('SELECT id FROM invoice_drafts WHERE parent_id=?1 ORDER BY created_at DESC, id DESC LIMIT 1').bind(h.draft_id).first<{ id: string }>();
      if (next) return { invoice_id: invoiceId, draft_id: next.id, replay: true };
    }
  }
  const inv = await ctx.db.prepare('SELECT status,family_id FROM invoices WHERE id=?1').bind(invoiceId).first<{ status: string; family_id: string }>();
  if (inv && inv.status === 'void') return conflict('الفاتورة دي ملغاة أصلًا — مفيش إصدار شغّال يترجّع. لو محتاج تعدّل، أصدر فاتورة جديدة من شاشة الإصدار.','invalid_state');
  if (!h) {
    if (!inv) {
      const d = await ctx.db.prepare('SELECT id FROM invoice_drafts WHERE id=?1').bind(invoiceId).first();
      if (d) return conflict('الفاتورة دي لسه مسودة، ما اتصدرتش أصلًا — عدّلها من شاشة الإصدار على طول، مفيش حاجة تترجّع.','invalid_state');
    }
    return notFound('invoice unavailable','invalid_state');
  }
  const fam = await ctx.db.prepare('SELECT deleted_at, merged_into_id, anonymized_at FROM families WHERE id=?1').bind(inv!.family_id).first<{ deleted_at: string | null; merged_into_id: string | null; anonymized_at: string | null }>();
  if (!fam || fam.deleted_at !== null || fam.merged_into_id !== null || fam.anonymized_at !== null)
    return conflict(fam && fam.anonymized_at !== null
      ? 'أسرة الفاتورة دي مجهّلة بطلب صاحبها، ومينفعش ترجع الفاتورة لمسودة لأن مفيش أسرة شغالة تتفتح ليها المسودة.'
      : 'أسرة الفاتورة دي مش شغالة (اتحذفت أو اتدمجت في أسرة تانية)، ومينفعش ترجع الفاتورة لمسودة. لو الدمج هو السبب، راجع الفاتورة من كارت الأسرة الجديدة.');
  const blocked = await firstReturnGuard(ctx.db, invoiceId);
  if (blocked) return conflict(blocked);
  const original = await ctx.db.prepare("SELECT posting_date FROM journal_entries WHERE source_type='invoice' AND source_id=?1 AND posting_kind='issue' AND status='posted'").bind(invoiceId).first<{ posting_date: string }>();
  if (original && await ctx.db.prepare('SELECT 1 FROM ledger_effective_period_locks WHERE period=?1').bind(original.posting_date.slice(0, 7)).first())
    return conflict(RETURN_GUARD_MESSAGES.lockedPeriod);
  try {
    const r = await returnInvoiceToDraft(ctx, { draft_id: h.draft_id, reason_code: 'other', reason_text: why.trim() }, [
      { sql: "SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM payment_links WHERE invoice_id=?1 AND status IN ('creating','open','cancelling') AND deleted_at IS NULL)", args: [invoiceId] },
      { sql: "SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM payment_request_allocations a JOIN payment_requests q ON q.id=a.request_id AND q.currency=a.currency WHERE a.invoice_id=?1 AND a.deleted_at IS NULL AND q.status='pending')", args: [invoiceId] },
    ]);
    return { invoice_id: invoiceId, draft_id: r.draft_id, replay: false };
  } catch (e) {
    // الخاسر في تزامن نداءين: المسودة المؤكدة بقيت returned قبل ما تصله المعاملة، أو حارس tx_guards وقع عند الكوميت، أو UNIQUE اللحظة الأخيرة —
    // رسالة عربية واضحة بدل النص الإنجليزي العام (ملاحظة QA، رِلي المنسق 6:31 م و6:36 م)
    if (e instanceof ApiError && e.code === 'conflict' && ['confirmed draft unavailable', 'record changed since you loaded it; reload', 'invoice draft conflicts with existing records'].includes(e.message))
      return conflict('حد تاني عدّل الفاتورة دي في نفس اللحظة. حدّث الصفحة وجرّب تاني.','record_changed');
    throw e;
  }
}

/** الخيار أ (قرار أحمد، التصميم المقفول #18): مفيش إلغاء مباشر للفاتورة الصادرة.
 *  المسار المعتمد: إرجاع لمسودة (بيعكس قيد الإصدار ويحوّل الأصل لـ void ويفتح مسودة بديلة)، وبعدها إلغاء البديلة.
 *  الفاتورة اللي عليها دفعة سارية بتتعكس الدفعة الأول من شاشة المدفوعات بموظف مخوّل تاني، وبعدها الإرجاع يبقى متاح. */
export async function voidInvoice(ctx: Ctx, invoiceId: string, input: unknown) {
  const role = actorArgs(ctx)[1] as Role;
  if (!scopeFor(role, 'billing.voidInvoice')) throw new ApiError('forbidden', 'إلغاء الفاتورة للمالك أو أمين الحسابات بصلاحية إلغاء صريحة بس.');
  body(input);
  const issued = await ctx.db.prepare("SELECT 1 AS x FROM invoice_draft_history WHERE invoice_id=?1 AND status='confirmed'").bind(invoiceId).first();
  if (issued) return conflict('الإلغاء المباشر للفاتورة الصادرة مقفول. المسار المعتمد: ارجع الفاتورة لمسودة، وبعدها الغي المسودة البديلة. ولو عليها دفعة سارية، اعكس الدفعة الأول من شاشة المدفوعات.','invalid_state');
  throw notFound('invoice unavailable','invalid_state');
}
