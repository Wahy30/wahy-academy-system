// كشف حساب الأسرة (طلب أحمد 5 ديسمبر 8:30 ص، المجموعة 1): شاشة كاملة فيها الفواتير والدفعات
// والإشعارات الدائنة والمرتجعات والرصيد لكل عملة. قراءة بس، من نفس جداول المحاسبة الموجودة.
import { ApiError } from '../../contracts/api';
import type { Currency } from '../../contracts/types';
import { isUlid } from '../../shared/ulid';
import { FAMILY_AND_MERGED_SQL, familyNameStates } from '../families/queries';
import type { Ctx } from './service';

// نفس تعريفات التسوية المستخدمة في قايمة الفواتير (queries.ts): الكاش = تخصيصات مش معكوسة،
// والمُسوّى = كاش + تخفيض دين إشعار دائن مؤكد + رصيد دائن مطبّق.
const CASH = "COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.invoice_id=i.id AND a.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM payment_reversals r JOIN payment_reversal_receipts s ON s.id=r.id WHERE r.payment_id=a.payment_id)),0)";
const CREDIT = "(COALESCE((SELECT SUM(h.debt_reduction) FROM credit_notes n JOIN credit_note_history h ON h.note_id=n.id WHERE n.invoice_id=i.id AND h.status='confirmed'),0)+COALESCE((SELECT SUM(a.amount) FROM credit_applications a WHERE a.invoice_id=i.id),0))";
const ALLOCATED = '(' + CASH + '+' + CREDIT + ')';

export interface StatementInvoice {
  id: string; reference: string | null; period_start: string; period_end: string; due_date: string;
  // تاريخ الترحيل = قيد الإصدار المرحّل. الفاتورة بتتحسب في الشهر ده، والفترة حاجة تانية (قرار 5 ديسمبر).
  posted_on: string | null;
  currency: Currency; total: number; status: string; cash: number; credit: number; allocated: number; remaining: number;
}
export interface StatementPayment {
  id: string; reference: string | null; paid_at: string; amount: number; currency: Currency; kind: string; reversed: boolean;
}
export interface StatementCreditNote {
  id: string; reference: string | null; invoice_reference: string | null; created_at: string;
  amount: number; currency: Currency; status: string; debt_reduction: number; credit_amount: number;
}
export interface StatementRefund {
  id: string; payment_reference: string | null; created_at: string; amount: number; currency: Currency; reason_code: string;
}
// عكس الدفعة حركة مستقلة (قرار أحمد 5 ديسمبر): التخصيصات بتاعت الدفعة المعكوسة مستثناة أصلًا من CASH،
// فالعكس بيتعرض كسطر حركة ومابيتخصمش تاني من المتبقي.
export interface StatementReversal {
  id: string; payment_reference: string | null; created_at: string; amount: number; currency: Currency;
  mode: string; reason_code: string; reversal_reason: string | null;
}
export interface StatementTotal {
  // الحساب مقفول: invoiced − paid − credited = remaining بالظبط.
  // المرتجعات (refunds) برة المعادلة: بترجع فلوس للأسرة ومابتغيّرش المتبقي على الفاتورة، وبتتعرض في كارت لوحده.
  // العكس (reversals) كمان برة المعادلة: تخصيصاته متستثناة من paid، فخصمه تاني كان هيخصم المبلغ مرتين.
  // over_allocated = مجموع السالب (فاتورة مخصص لها أكتر من إجماليها). مش بيتخصم من remaining عشان الرقم
  // اللي على الأسرة يفضل صح، وبيتعرض كسطر استثناء لوحده (قرار أحمد 5 ديسمبر: السالب يبان، ميتقصّش).
  currency: Currency; invoiced: number; paid: number; credited: number; remaining: number; refunds: number; reversals: number; over_allocated: number;
}
// سطر استثناء: بيانات متناقضة لازم تبان للمستخدم بدل ما تتقصّ لصفر. المبلغ موجب هنا (قيمة الزيادة).
export interface StatementException {
  code: 'over_allocated_invoice'; invoice_id: string; reference: string | null; amount: number; currency: Currency;
}
export interface FamilyStatement {
  family: { id: string; name: string | null; state: string };
  exceptions: StatementException[];
  invoices: StatementInvoice[];
  payments: StatementPayment[];
  credit_notes: StatementCreditNote[];
  refunds: StatementRefund[];
  reversals: StatementReversal[];
  totals: StatementTotal[];
  truncated: boolean;
}

const LIMIT = 200;

export async function readFamilyStatement(ctx: Ctx, familyId: string): Promise<FamilyStatement> {
  if (!isUlid(familyId)) throw new ApiError('validation', 'family id must be a ULID', 'field_invalid_format', 'family_id');
  const names = await familyNameStates(ctx.db, [familyId]);
  const fam = names.get(familyId);
  // مجهّلة أو محذوفة ← مش متاحة (نفس قاعدة باقي شاشات الفلوس)؛ مفيش أسرة بالمعرّف ده ← not_found.
  if (!fam || fam.state === 'erased') throw new ApiError('not_found', 'family unavailable');

  const args = [familyId];
  const invoices = (await ctx.db.prepare(
    `SELECT i.id,i.reference,i.period_start,i.period_end,i.due_date,i.currency,i.total,i.status,
      (SELECT MIN(j.posting_date) FROM journal_entries j WHERE j.source_type='invoice' AND j.source_id=i.id AND j.posting_kind='issue' AND j.status='posted') AS posted_on,
      ${CASH} AS cash,${CREDIT} AS credit,${ALLOCATED} AS allocated
     FROM invoices i
     WHERE i.family_id IN ${FAMILY_AND_MERGED_SQL} AND i.deleted_at IS NULL
     ORDER BY COALESCE(posted_on,'') DESC, i.period_start DESC, i.id DESC LIMIT ${LIMIT + 1}`,
  ).bind(...args).all<Omit<StatementInvoice, 'remaining'>>()).results;

  const payments = (await ctx.db.prepare(
    `SELECT p.id,p.reference,p.paid_at,p.amount,p.currency,p.kind,
       EXISTS(SELECT 1 FROM payment_reversals r JOIN payment_reversal_receipts s ON s.id=r.id WHERE r.payment_id=p.id) AS reversed
     FROM payments p WHERE p.family_id IN ${FAMILY_AND_MERGED_SQL} AND p.kind='payment' AND p.deleted_at IS NULL
     ORDER BY p.paid_at DESC, p.id DESC LIMIT ${LIMIT + 1}`,
  ).bind(...args).all<Omit<StatementPayment, 'reversed'> & { reversed: number }>()).results;

  const notes = (await ctx.db.prepare(
    `SELECT n.id,n.invoice_id,i.reference AS invoice_reference,h.created_at,n.amount,n.currency,h.status,h.debt_reduction,h.credit_amount
     FROM credit_notes n
     JOIN credit_note_history h ON h.note_id=n.id AND h.version=(SELECT MAX(x.version) FROM credit_note_history x WHERE x.note_id=n.id)
     JOIN invoices i ON i.id=n.invoice_id
     WHERE i.family_id IN ${FAMILY_AND_MERGED_SQL} AND i.deleted_at IS NULL
     ORDER BY h.created_at DESC, n.id DESC LIMIT ${LIMIT + 1}`,
  ).bind(...args).all<StatementCreditNote & { invoice_id: string }>()).results;

  const refunds = (await ctx.db.prepare(
    `SELECT r.id,p.reference AS payment_reference,r.created_at,r.amount,r.currency,r.reason_code
     FROM refunds r JOIN payments p ON p.id=r.payment_id
     WHERE p.family_id IN ${FAMILY_AND_MERGED_SQL} AND p.deleted_at IS NULL
     ORDER BY r.created_at DESC, r.id DESC LIMIT ${LIMIT + 1}`,
  ).bind(...args).all<StatementRefund>()).results;

  // العكس المؤكد بس (اللي له إيصال) — نفس شرط ALLOCATED، فالسطور دي بتفسر الفرق في عمود المدفوع.
  const reversals = (await ctx.db.prepare(
    `SELECT v.id,p.reference AS payment_reference,v.created_at,v.amount,v.currency,v.mode,v.reason_code,v.reversal_reason
     FROM payment_reversals v
     JOIN payment_reversal_receipts s ON s.id=v.id
     JOIN payments p ON p.id=v.payment_id
     WHERE p.family_id IN ${FAMILY_AND_MERGED_SQL} AND p.deleted_at IS NULL
     ORDER BY v.created_at DESC, v.id DESC LIMIT ${LIMIT + 1}`,
  ).bind(...args).all<StatementReversal>()).results;

  const truncated = invoices.length > LIMIT || payments.length > LIMIT || notes.length > LIMIT || refunds.length > LIMIT || reversals.length > LIMIT;
  const invoiceRows: StatementInvoice[] = invoices.slice(0, LIMIT).map((r) => ({
    ...r,
    // مفيش Math.max: السالب معناه تخصيص أكتر من الإجمالي (عيب بيانات) وبيظهر زي ما هو + سطر استثناء تحت.
    remaining: r.status === 'void' ? 0 : r.total - r.allocated,
  }));

  const paymentRows: StatementPayment[] = payments.slice(0, LIMIT).map((p) => ({ ...p, reversed: p.reversed === 1 }));
  const exceptions = statementExceptions(invoiceRows);
  return {
    family: { id: familyId, name: fam.name, state: fam.state },
    exceptions,
    invoices: invoiceRows,
    payments: paymentRows,
    credit_notes: notes.slice(0, LIMIT),
    refunds: refunds.slice(0, LIMIT),
    reversals: reversals.slice(0, LIMIT),
    totals: totalsOf(invoiceRows, refunds.slice(0, LIMIT), reversals.slice(0, LIMIT)),
    truncated,
  };
}

// سطور الاستثناء من صفوف الفواتير: كل فاتورة مخصص لها أكتر من إجماليها (remaining سالب) بتطلع سطر بالمبلغ الموجب.
export function statementExceptions(rows: StatementInvoice[]): StatementException[] {
  return rows.filter((i) => i.remaining < 0).map((i) => ({ code: 'over_allocated_invoice' as const, invoice_id: i.id, reference: i.reference, amount: -i.remaining, currency: i.currency }));
}
/** الإجماليات لكل عملة لوحدها — مفيش جمع بين USD وEGP (قرار أحمد 1 ديسمبر، ق6). */
export function totalsOf(invoices: StatementInvoice[], refunds: StatementRefund[], reversals: StatementReversal[]): StatementTotal[] {
  const out = new Map<Currency, StatementTotal>();
  const get = (c: Currency): StatementTotal => { const found = out.get(c); if (found) return found; const fresh: StatementTotal = { currency: c, invoiced: 0, paid: 0, credited: 0, remaining: 0, refunds: 0, reversals: 0, over_allocated: 0 }; out.set(c, fresh); return fresh; };
  for (const i of invoices) {
    if (i.status === 'void') continue;
    // كل الأرقام من نفس صف الفاتورة: المحصّل = كاش + رصيد مطبّق، والمتبقي = الإجمالي − المحصّل.
    // فالمعادلة على الشاشة مقفولة: المفوتر − المحصّل − المخصوم = المتبقي.
    const t = get(i.currency);
    t.invoiced += i.total; t.paid += i.cash; t.credited += i.credit;
    // السالب مبيتخصمش من المتبقي (كان بيخفّض دين حقيقي على الأسرة)؛ بيتجمع في over_allocated ويتعرض كاستثناء.
    if (i.remaining < 0) t.over_allocated += -i.remaining; else t.remaining += i.remaining;
  }
  // المرتجعات كارت لوحده ومش مطروحة من المحصّل، عشان الأرقام تتجمع لنفس المتبقي.
  for (const r of refunds) get(r.currency).refunds += r.amount;
  // العكس حركة مستقلة: بيتجمع في عموده وبس، ومش مطروح من paid ولا من remaining.
  for (const v of reversals) get(v.currency).reversals += v.amount;
  return [...out.values()].filter((t) => t.invoiced || t.paid || t.credited || t.remaining || t.refunds || t.reversals || t.over_allocated);
}
