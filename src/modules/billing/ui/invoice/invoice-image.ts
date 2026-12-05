import { moneyText } from '../money';
import { noInvoiceReference, settlementLabels } from '../parts';
import type { Facts, FamilyData } from './types';

export type InvoiceLang = 'en' | 'ar';
/** بيانات الأكاديمية من الإعدادات (GET /api/settings/academy). مفيش اسم أو تواصل متكتب في الكود. */
export interface AcademyInfo { name: string; name_en: string; logo_url: string; whatsapp: string; email: string; website: string; address: string; payment_details: string; invoice_notes: string; logo_has_name: boolean }
export const NO_ACADEMY: AcademyInfo = { name: '', name_en: '', logo_url: '/logo.png', whatsapp: '', email: '', website: '', address: '', payment_details: '', invoice_notes: '', logo_has_name: true };
export type FooterIcon = 'whatsapp' | 'email' | 'web' | 'pin';
/** سطر في أسفل الفاتورة: نص، وأيقونة اختيارية قبله. السطر الفاضي مش بيتبني أصلًا. */
export interface InvoiceFooterRow { text: string; icon?: FooterIcon; title?: boolean }
/** كل سطر في الصورة. المبالغ كلها جاية جاهزة من facts (سجل الفاتورة)، مفيش حساب جديد هنا إلا صافي البند (مبلغ - الخصمين) زي المعاينة. الخصم بيظهر بس لو أكبر من صفر. */
export interface InvoiceImageRow { label: string; sub?: string; price?: string; discount?: string; value: string; strong?: boolean }
export interface InvoiceImageLabels { billedTo: string; reference: string; issued: string; due: string; period: string; price: string; discount: string }
export interface InvoiceImageModel {
  lang: InvoiceLang; labels: InvoiceImageLabels;
  academy: string; logoHasName: boolean; title: string; family: string; reference: string; issued: string;
  period: string; due: string; currency: string;
  lines: InvoiceImageRow[]; totals: InvoiceImageRow[]; footer: InvoiceFooterRow[];
  /** بلوك الشروط والأحكام على المستند — نص معتمد من فريق الصياغة (5 ديسمبر 2026)، بينزل حرفيًا في اللغتين. */
  terms: { title: string; items: string[] };
  /** بطاقة الرصيد: بتظهر بس لو السجل فيه تسوية معروفة. الحالة مدعومة بالسجل، والمتأخر مؤشر زيادة. */
  balance?: { kind: 'unpaid' | 'partial' | 'paid' | 'void'; pill: string; overdue?: string; amountLabel: string; amount: string; dueLabel: string; due: string; voidNotice?: string };
  asOf?: string;
}
const TEXT = {
  ar: { na: 'غير متاح', fam: 'أسرة بدون اسم', hidden: 'مخفي بطلب صاحبه', child: 'طفل بدون اسم', title: 'فاتورة اشتراك', billedTo: 'الفاتورة صادرة إلى', reference: 'رقم الفاتورة', issued: 'تاريخ الإصدار', due: 'تاريخ الاستحقاق', period: 'فترة الاشتراك', price: 'السعر', discount: 'الخصم',
    subtotal: 'إجمالي البنود', discounts: 'إجمالي الخصومات', total: 'إجمالي الفاتورة بعد الخصم', totalPlain: 'إجمالي الفاتورة', notReceipt: 'هذه فاتورة اشتراك وليست إيصال سداد', payment: 'بيانات الدفع', amountDue: 'المبلغ المستحق', paid: 'المدفوع', paidCash: 'المدفوع', creditSettled: 'مسدد من رصيد الأسرة', creditNote: 'مخصوم بإشعار دائن', overdue: 'متأخرة', voidNotice: 'هذه الفاتورة ملغاة ولا يوجد مبلغ مستحق.', asOf: 'حالة السداد حتى',
    termsTitle: 'الشروط والأحكام',
    terms: [
      'هذه فاتورة اشتراك شهري لدى أكاديمية وحي عن الفترة الموضحة بها.',
      'تُصدر الفاتورة قبل السداد، ولا تُعد إيصالًا أو إثباتًا للسداد.',
      'يُقبل السداد بالوسائل المعتمدة لدى الأكاديمية.',
      'عند الموافقة على طلب الاسترداد، تُسوّى القيمة المعتمدة بإشعار دائن.',
      'تُراعى في الإلغاء والاسترداد الحقوق المقررة للمستهلك وفقًا للقانون.',
    ] },
  en: { na: 'N/A', fam: 'Unnamed family', hidden: "Hidden at the owner's request", child: 'Unnamed child', title: 'Subscription Invoice', billedTo: 'Billed to', reference: 'Invoice no.', issued: 'Issue date', due: 'Due date', period: 'Subscription period', price: 'Price', discount: 'Discount',
    subtotal: 'Subtotal', discounts: 'Total discounts', total: 'Invoice total after discount', totalPlain: 'Invoice total', notReceipt: 'This is a subscription invoice, not a payment receipt', payment: 'Payment details', amountDue: 'Amount due', paid: 'Amount paid', paidCash: 'Paid', creditSettled: 'Settled from credit', creditNote: 'Reduced by credit note', unpaid: 'Unpaid', partly: 'Partially paid', paidFull: 'Paid', voided: 'Void', overdue: 'Overdue', voidNotice: 'This invoice is void. No amount is due.', asOf: 'Payment status as of',
    termsTitle: 'Terms and Conditions',
    terms: [
      'This is a monthly subscription invoice issued by Wahy Academy for the period shown on it.',
      'The invoice is issued before payment. It is not a payment receipt and is not proof of payment.',
      'Payment is accepted through the methods approved by the Academy.',
      'When a refund request is approved, the approved amount is settled by a credit note.',
      'Cancellations and refunds are subject to the rights granted to consumers under applicable law.',
    ] },
} as const;
/** اسم اتمسح بطلب صاحبه (القيمة المخزنة '[REDACTED]'): نفس تسمية الواجهة (NameText) على صورة الفاتورة والـ PDF بكل اللغات — ممنوع يتطبع خام (Dot round 10). */
/** اسم الطفل: ممسوح بطلب صاحبه ← «مخفي بطلب صاحبه»؛ فاضي فعلًا ← «طفل بدون اسم». ممنوع «غير متاح» على مستند العميل. */
const nameOr = (n: string | null | undefined, T: { child: string; hidden: string }) => n === '[REDACTED]' ? T.hidden : n?.trim() ? n : T.child;
/** الاسم مش مسموح يتعرض لهذا الحساب (restricted) أو الحالة مش معروفة: مفيش مستند ولا مشاركة ولا طباعة، وممنوع أي نص بديل. */
export class FamilyNameUnavailableError extends Error { constructor() { super('family name unavailable'); this.name = 'FamilyNameUnavailableError'; } }
export const FAMILY_NAME_UNAVAILABLE_NOTE = 'اسم الأسرة غير متاح لهذا الحساب، فمعاينة الفاتورة ومشاركتها وطباعتها متوقفة.';
/** أربع حالات بس من الـ API: named / unnamed / erased / restricted. غير كده (restricted، unknown، قيمة غريبة، أو غير موجودة) ← fail closed. */
const familyOr = (n: string | null | undefined, T: { hidden: string; fam: string }, state?: string | null) => {
  if (state === 'erased') return T.hidden;
  if (state === 'unnamed') return T.fam;
  // 'backfilled' = صف اتعبّى وقت الترحيل (0057): اسمه بيتعرض عادي من غير أي لافتة، والعلامة للتدقيق بس.
  if ((state === 'named' || state === 'backfilled') && n?.trim()) return n === '[REDACTED]' ? T.hidden : n.trim();
  throw new FamilyNameUnavailableError();
};
/** اسم الباقة بالإنجليزي من مفتاحها (m30_w2). مفتاح غريب ← مفيش اسم. */
export function packageLabel(key: string | null | undefined, lang: InvoiceLang, arLabels: Record<string, string>): string | undefined {
  if (!key) return undefined;
  if (lang === 'ar') return Object.hasOwn(arLabels, key) ? arLabels[key] : undefined;
  const m = /^m(\d{1,3})_w(\d{1,2})$/.exec(key);
  return m ? m[1] + ' min × ' + m[2] + ' per week' : undefined;
}
/** canvas: بعض المتصفحات (iOS) مش بتحترم علامات العزل، فنشيل علامة العزل الخارجية ونضبط c.direction صراحة (رقم واتساب / اسم مختلط). */
export function splitIsolate(t: string, base: 'ltr' | 'rtl'): { text: string; dir: 'ltr' | 'rtl' } {
  const first = t.charAt(0), last = t.charAt(t.length - 1);
  if ((first === '\u2066' || first === '\u2067' || first === '\u2068') && last === '\u2069') {
    const inner = t.slice(1, -1);
    if (!/[\u2066-\u2069]/.test(inner)) {
      if (first === '\u2066') return { text: inner, dir: 'ltr' };
      if (first === '\u2067') return { text: inner, dir: 'rtl' };
      const m = /[A-Za-z\u0600-\u06FF]/.exec(inner);
      return { text: inner, dir: m ? (m[0] < '\u0600' ? 'ltr' : 'rtl') : base };
    }
  }
  return { text: t, dir: base };
}
const isolateLtr = (t: string) => '\u2066' + t + '\u2069';
/** م219: نصوص حالة السداد العربية في الصورة من نفس مصدر القوايم (settlementLabels في parts.tsx) — ممنوع نص حالة مكتوب يدوي في الصورة. الإنجليزي من TEXT.en لأن القوايم عربية بس. */
const pillText = (kind: 'unpaid' | 'partial' | 'paid' | 'void', lang: InvoiceLang) => lang === 'ar' ? settlementLabels[kind === 'unpaid' ? 'open' : kind] : kind === 'paid' ? TEXT.en.paidFull : kind === 'partial' ? TEXT.en.partly : kind === 'unpaid' ? TEXT.en.unpaid : TEXT.en.voided;
/** أسفل الفاتورة كله من إعدادات الأكاديمية؛ أي حقل فاضي مش بيظهر. */
export function buildFooter(a: AcademyInfo, lang: InvoiceLang): InvoiceFooterRow[] {
  const T = TEXT[lang], name = (lang === 'en' ? a.name_en || a.name : a.name || a.name_en).trim(), rows: InvoiceFooterRow[] = [{ text: T.notReceipt }];
  if (lang === 'ar') rows.push({ text: name ? 'شكرًا لثقتكم ب' + name : 'شكرًا لثقتكم' }); else rows.push({ text: name ? 'Thank you for choosing ' + name : 'Thank you' });
  const notes = a.invoice_notes.trim(); if (notes) rows.push({ text: notes });
  if (a.whatsapp.trim()) rows.push({ icon: 'whatsapp', text: isolateLtr(a.whatsapp.trim()) });
  if (a.email.trim()) rows.push({ icon: 'email', text: isolateLtr(a.email.trim()) });
  if (a.website.trim()) rows.push({ icon: 'web', text: isolateLtr(a.website.trim()) });
  if (a.address.trim()) rows.push({ icon: 'pin', text: a.address.trim() });
  return rows;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
/** DD/MM/YYYY بأرقام غربية من تاريخ yyyy-mm-dd. */
export const dmy = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) ? d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) : 'غير متاح';
/** Gemini 123: شكل تاريخ واحد طويل بلغة المستند — «20 فبراير 2027» / «20 February 2027». م219: العربي كل رقم فيه وحدة LTR معزولة جوه السطر RTL (اليوم يمين والسنة شمال) — عزل التاريخ كله LTR كان بيقلبه «ديسمبر 2026 3». */
const arLongDate = (fmt: Intl.DateTimeFormat, dt: Date) => { const p = fmt.formatToParts(dt), g = (t: Intl.DateTimeFormatPartTypes) => p.find(x => x.type === t)?.value ?? ''; return isolateLtr(g('day')) + ' ' + g('month') + ' ' + isolateLtr(g('year')); };
export const longDate = (d: string, lang: InvoiceLang) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return 'غير متاح'; const fmt = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { timeZone: 'UTC', dateStyle: 'long' }); return lang === 'ar' ? arLongDate(fmt, new Date(d + 'T00:00:00.000Z')) : fmt.format(new Date(d + 'T00:00:00.000Z')); };
const addDay = (d: string, n: number) => { const t = new Date(d + 'T00:00:00.000Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** وقت الإصدار من الـ ULID المخزن (أول 10 حروف = ميلي ثانية)؛ بيتعرض بتوقيت القاهرة. مفيش حقل تاريخ إصدار منفصل متخزن. */
export function issueDate(id: string, lang: InvoiceLang = 'en'): string {
  let ms = 0; for (const ch of id.slice(0, 10).toUpperCase()) { const v = B32.indexOf(ch); if (v < 0) return 'غير متاح'; ms = ms * 32 + v; }
  if (!Number.isFinite(ms) || ms < 1e12 || ms > 4e12) return 'غير متاح';
  const fmt = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { timeZone: 'Africa/Cairo', dateStyle: 'long' });
  return lang === 'ar' ? arLongDate(fmt, new Date(ms)) : fmt.format(new Date(ms));
}
const iso = (t: string) => '\u2068' + t + '\u2069'; // الأسماء: اتجاه تلقائي
const ltr = (t: string) => '\u2066' + t + '\u2069'; // الأرقام والمبالغ: LTR معزول (علشان علامة الناقص تفضل قبل الرقم) // عزل اتجاه الاسم/الرقم عن باقي السطر (RTL/LTR مختلط)
export const MAX_IMAGE_LINES = 40;

/** الصورة بتتبني من facts اللي اتأكدت + دليل الأسرة. أي عدم اتساق ← رفض (مفيش صورة بمبلغ أسرة واسم أسرة تانية). */
export function validateInvoiceExport(facts: Facts, data: FamilyData): void {
  const ok = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n);
  if (facts.family_id !== data.family.id) throw new Error('family mismatch');
  if (!facts.lines.length || facts.lines.length > MAX_IMAGE_LINES) throw new Error('line count');
  let net = 0, gross = 0;
  for (const l of facts.lines) {
    if (l.currency !== facts.currency || !ok(l.amount) || !ok(l.line_discount) || !ok(l.invoice_discount)) throw new Error('line invalid');
    if (!data.subscriptions.some(x => x.id === l.subscription_id)) throw new Error('subscription not in family');
    net += l.amount - l.line_discount - l.invoice_discount; gross += l.amount;
  }
  if (!ok(facts.total) || !ok(facts.subtotal) || net !== facts.total || gross !== facts.subtotal || facts.subtotal - facts.total !== facts.discount_total) throw new Error('totals do not reconcile');
}

const addDays = addDay;
function shell(lang: InvoiceLang, academy: AcademyInfo, id: string, family: string | null, ps: string, pe: string, due: string, currency: string, familyState?: string | null, ref?: string) {
  const T = TEXT[lang], na = T.na, name = (lang === 'en' ? academy.name_en || academy.name : academy.name || academy.name_en).trim(), issued = issueDate(id, lang);
  const range = lang === 'ar' ? 'من ' + longDate(ps, lang) + ' إلى ' + longDate(addDays(pe, -1), lang) : longDate(ps, lang) + ' – ' + longDate(addDays(pe, -1), lang);
  // المرجع من العمود بس (رِلي المنسق 7:35 م): مفيش رقم مخترع من المعرف. فاتورة مرحّلة بلا مرجع = خطأ داتا يتسجّل بوضوح، ومكان الرقم بيبقى الشرطة noInvoiceReference.
  if (ref === undefined) console.error('invoice without stored reference', JSON.stringify({ invoice_id: id }));
  return { lang, labels: { billedTo: T.billedTo, reference: T.reference, issued: T.issued, due: T.due, period: T.period, price: T.price, discount: T.discount }, academy: name, logoHasName: academy.logo_has_name, title: T.title,
    family: familyOr(family, T, familyState), reference: ref ?? noInvoiceReference, issued: issued === 'غير متاح' ? na : issued, period: range.replaceAll('غير متاح', na), due: longDate(due, lang).replace('غير متاح', na), currency, footer: buildFooter(academy, lang), terms: { title: T.termsTitle, items: [...T.terms] } };
}
function totalsRows(lang: InvoiceLang, subtotal: number, discount: number, total: number, m: (n: number) => string): InvoiceImageRow[] {
  const T = TEXT[lang];
  return [...(discount > 0 ? [{ label: T.subtotal, value: m(subtotal) }, { label: T.discounts, value: m(-discount) }] : []), { label: discount > 0 ? T.total : T.totalPlain, value: m(total), strong: true }];
}
export interface BuildOptions { lang?: InvoiceLang; academy?: AcademyInfo; now?: Date; reference?: string }
// رِلي المنسق 2:39 م (QA): الفوتر بيطبع بتوقيت القاهرة فعلًا (en-GB + Africa/Cairo)، والتعديل هنا 12 ساعة بـ ص/م وAM/PM — التوقيت نفسه ماتغيرش.
const cairoParts = (now: Date) => { const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now); const g = (t: string) => p.find(x => x.type === t)?.value ?? ''; const h = Number(g('hour')), h12 = h % 12 === 0 ? 12 : h % 12; return { date: g('year') + '-' + g('month') + '-' + g('day'), time: `${h12}:${g('minute')} ${h < 12 ? 'AM' : 'PM'}`, hm: `${h12}:${g('minute')}`, mer: h < 12 ? 'ص' : 'م' }; };
export function buildInvoiceImageModel(facts: Facts, data: FamilyData, id: string, opt: BuildOptions = {}): InvoiceImageModel {
  validateInvoiceExport(facts, data);
  const lang = opt.lang ?? 'en', m = (n: number) => moneyText(n, facts.currency);
  return {
    ...shell(lang, opt.academy ?? NO_ACADEMY, id, data.family.name, facts.period_start, facts.period_end, facts.due_date, facts.currency, data.family.name === '[REDACTED]' ? 'erased' : data.family.name?.trim() ? 'named' : 'unnamed', opt.reference),
    lines: facts.lines.map(l => {
      const s = data.subscriptions.find(x => x.id === l.subscription_id);
      const disc = l.line_discount + l.invoice_discount;
      const sub = lang === 'en' ? packageLabel(s?.packageKey, 'en', {}) : s?.packageName ?? undefined;
      return { label: nameOr(s?.childName, TEXT[lang]), sub, price: m(l.amount), ...(disc > 0 ? { discount: m(-disc) } : {}), value: m(l.amount - l.line_discount - l.invoice_discount) };
    }),
    totals: totalsRows(lang, facts.subtotal, facts.discount_total, facts.total, m),
  };
}

/** نفس شكل الصورة بعد الإصدار، لكن من سجل الفاتورة المخزن (فواتير قديمة). خصم البند المخزن = خصم البند + نصيبه من خصم الفاتورة. */
export interface StoredInvoice { void_reason?: string | null; returned_as_credit?: number | null; reference?: string | null; id: string; period_start: string; period_end: string; due_date: string; currency: 'USD' | 'EGP'; subtotal: number; discount_total: number; total: number;
  family_name: string | null; family_name_state?: string | null; status?: string; paid_amount?: number | null; credit_applied?: number | null; credit_note_reduction?: number | null; remaining?: number | null; lines: { amount: number; discount_amount: number; child_name: string | null; package_key: string | null }[] }
// م216: جملة تحويل الرصيد بتسمي المبلغ المتحول بالظبط. المبلغ بنفس moneyText بتاع باقي الصورة حرفيًا (أرقام لاتينية + نقطتين عشريتين + كود ISO) — قاعدة المالك إن كل رقم في المستند بشكل واحد. صفر أو null = الجملة مبتتقالش.
// م219: المبلغ وحدة LTR معزولة (bidi isolate) عشان يطلع «40.00 USD» في العربي والإنجليزي، بنفس moneyText.
const creditSentence = (n: number, cur: 'USD' | 'EGP', lang: InvoiceLang) => lang === 'ar' ? 'أُضيف ' + isolateLtr(moneyText(n, cur)) + ' إلى رصيد الأسرة عن هذه الفاتورة.' : isolateLtr(moneyText(n, cur)) + " was added to the family's credit balance for this invoice.";
const VOID_WHY: Record<string, Record<InvoiceLang, string>> = { correction: { ar: 'السبب: تصحيح.', en: 'Reason: correction.' }, duplicate: { ar: 'السبب: فاتورة مكررة.', en: 'Reason: duplicate invoice.' }, service_cancelled: { ar: 'السبب: إلغاء الخدمة.', en: 'Reason: service cancelled.' }, other: { ar: 'السبب: سبب آخر.', en: 'Reason: other.' } };
export function buildStoredInvoiceModel(inv: StoredInvoice, packageLabels: Record<string, string>, opt: BuildOptions = {}): InvoiceImageModel {
  const ok = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n);
  if (!inv.lines.length || inv.lines.length > MAX_IMAGE_LINES) throw new Error('line count');
  let net = 0, gross = 0;
  for (const l of inv.lines) { if (!ok(l.amount) || !ok(l.discount_amount) || l.discount_amount > l.amount) throw new Error('line invalid'); net += l.amount - l.discount_amount; gross += l.amount; }
  if (net !== inv.total || gross !== inv.subtotal || inv.subtotal - inv.total !== inv.discount_total) throw new Error('totals do not reconcile');
  const lang = opt.lang ?? 'en', m = (n: number) => moneyText(n, inv.currency), T = TEXT[lang];
  // الرصيد: لو الحالة اتبعتت (فاتورة صادرة) لازم الرصيد يكون معروف، وإلا الإخراج بيتوقف (مفيش صفر مفترض).
  let balance: InvoiceImageModel['balance'], asOf: string | undefined; const extra: InvoiceImageRow[] = [];
  if (inv.status !== undefined) {
    const { date, time } = cairoParts(opt.now ?? new Date()), rem = inv.remaining, paid = inv.paid_amount;
    if (inv.status === 'void') balance = { kind: 'void', pill: pillText('void', lang), amountLabel: T.amountDue, amount: '', dueLabel: T.due, due: '', voidNotice: T.voidNotice + (VOID_WHY[inv.void_reason ?? ''] ? ' ' + VOID_WHY[inv.void_reason ?? ''][lang] : '') + (typeof inv.returned_as_credit === 'number' && inv.returned_as_credit > 0 ? ' ' + creditSentence(inv.returned_as_credit, inv.currency, lang) : '') };
    else {
      if (typeof rem !== 'number' || !Number.isSafeInteger(rem) || rem < 0 || rem > inv.total) throw new Error('balance unavailable');
      const kind = rem === 0 ? 'paid' : rem < inv.total ? 'partial' : 'unpaid', late = rem > 0 && /^\d{4}-\d{2}-\d{2}$/.test(inv.due_date) && inv.due_date < date;
      balance = { kind, pill: pillText(kind, lang), ...(late ? { overdue: T.overdue } : {}), amountLabel: T.amountDue, amount: m(rem), dueLabel: T.due, due: longDate(inv.due_date, lang).replace('غير متاح', T.na) };
      // FIN-47: كل جزء سداد بسطره. المبالغ بتيجي من الخادم منفصلة (نقدي / رصيد أسرة / إشعار دائن) — مش مشتقة من الفرق،
      // عشان فاتورة اتخصمت بإشعار دائن ما تتطبعش «مسدد من الرصيد». أي جزء مش معروف (null) مبيتطبعش ومبيتحسبش.
      const known = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= inv.total;
      const cash = known(paid) ? paid : null, credit = known(inv.credit_applied) ? inv.credit_applied : null, note = known(inv.credit_note_reduction) ? inv.credit_note_reduction : null;
      // م214 (Dot): أي جزء مجهول (null) يوقف الإخراج زي حارس الجمع — مفيش صورة بأجزاء ناقصة. التسمية «المدفوع» (مش «مدفوع نقدًا»: المستند ميدّعيش طريقة دفع)، وصف الصفر مبيتطبعش.
      if (cash === null || credit === null || note === null) throw new Error('balance unavailable');
      if (cash > 0) extra.push({ label: T.paidCash, value: m(cash) });
      if (credit > 0) extra.push({ label: T.creditSettled, value: m(credit) });
      if (note > 0) extra.push({ label: T.creditNote, value: m(note) });
      // الأرصدة لازم تجمع للإجمالي، وإلا الصورة بتطبع أرقام مش متماسكة — نفس مبدأ سطر «balance unavailable» فوق.
      if (cash + credit + note + rem !== inv.total) throw new Error('balance unavailable');
      extra.push({ label: T.amountDue, value: m(rem) });
    }
    // رِلي المنسق 8:19 م: «8:18 م» مش «م 8:18» — الرقم يتعزل LTR لوحده والـ ص/م تفضل في سياق السطر.
    const { hm, mer } = cairoParts(opt.now ?? new Date());
    if (balance && (balance.kind === 'partial' || balance.kind === 'unpaid')) asOf = T.asOf + ' ' + longDate(date, lang) + (lang === 'ar' ? '، ' + isolateLtr(hm) + ' ' + mer + ' بتوقيت القاهرة' : ', ' + time + ' Cairo time');
  }
  return {
    ...shell(lang, opt.academy ?? NO_ACADEMY, inv.id, inv.family_name, inv.period_start, inv.period_end, inv.due_date, inv.currency, inv.family_name_state, inv.reference ?? undefined),
    ...(balance ? { balance } : {}), ...(asOf ? { asOf } : {}),
    lines: inv.lines.map(l => ({ label: nameOr(l.child_name, TEXT[lang]), sub: packageLabel(l.package_key, lang, packageLabels), price: m(l.amount), ...(l.discount_amount > 0 ? { discount: m(-l.discount_amount) } : {}), value: m(l.amount - l.discount_amount) })),
    totals: [...totalsRows(lang, inv.subtotal, inv.discount_total, inv.total, m), ...extra],
  };
}

const W = 1080, PAD = 56, FONT = '"Cairo","IBM Plex Sans Arabic","Noto Naskh Arabic",Tahoma,sans-serif';
// اسم الملف من المرجع المخزن (0137) — نفس الرقم اللي على الصورة، مش اشتقاق جديد من المعرف.
export function invoiceFileName(reference: string, ext: 'png' | 'pdf' = 'png', lang: InvoiceLang = 'en') { return 'Wahy_' + reference + '-' + lang.toUpperCase() + '.' + ext; }

/** أيقونات صغيرة inline (SVG paths على شبكة 24x24) بتترسم على الكانفس، فبتظهر في الـ PNG والـ PDF. من غير مكتبة ولا ملف خارجي. */
const ICONS: Record<FooterIcon, { stroke: string[]; fill: string[]; color: string }> = {
  whatsapp: { stroke: ['M12 3a9 9 0 0 0-7.8 13.5L3 21l4.6-1.2A9 9 0 1 0 12 3z'], fill: ['M9 7.8c-.5.5-.7 1.5-.2 2.7 1 2.3 2.9 4 5.1 4.7 1 .3 1.8 0 2.3-.6.3-.4.1-.8-.2-1l-1.5-.8c-.3-.1-.6 0-.8.3l-.4.5c-1.2-.4-2.2-1.4-2.8-2.6l.5-.5c.2-.2.3-.5.1-.8L10.5 7.9c-.2-.3-.9-.4-1.5-.1z'], color: '#1FA855' },
  email: { stroke: ['M3 5.5h18v13H3z', 'M3.5 6.5 12 13l8.5-6.5'], fill: [], color: '#004335' },
  web: { stroke: ['M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z', 'M3 12h18', 'M12 3c3.2 3 3.2 15 0 18', 'M12 3c-3.2 3-3.2 15 0 18'], fill: [], color: '#004335' },
  pin: { stroke: ['M12 21s-6.5-5.7-6.5-10.5a6.5 6.5 0 0 1 13 0C18.5 15.3 12 21 12 21z', 'M12 8.2a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 1 0 0-4.6z'], fill: [], color: '#004335' },
};
const ICON = 34;
function drawIcon(c: CanvasRenderingContext2D, icon: FooterIcon, x: number, y: number) {
  const d = ICONS[icon], k = ICON / 24;
  c.save(); c.translate(x, y); c.scale(k, k); c.strokeStyle = d.color; c.fillStyle = d.color; c.lineWidth = 1.8; c.lineJoin = 'round'; c.lineCap = 'round';
  for (const p of d.stroke) c.stroke(new Path2D(p));
  for (const p of d.fill) c.fill(new Path2D(p));
  c.restore();
}

export async function renderInvoicePng(model: InvoiceImageModel, logo?: HTMLImageElement | null): Promise<Blob> {
  if (model.lines.length > MAX_IMAGE_LINES) throw new Error('too many lines');
  try { await Promise.all(['700 32px Cairo', '400 32px Cairo'].map(f => document.fonts?.load(f))); await document.fonts?.ready; } catch { /* خط النظام */ }
  const rtl = model.lang === 'ar', L = model.labels, VO = rtl ? 220 : 330, DV = rtl ? 490 : 540, rows = model.lines.length;
  const termsH = model.terms.items.length ? 70 + model.terms.items.length * 70 : 0; // مساحة كفاية: كل بند ممكن ياخد سطرين في أي لغة
  const H = 640 + (model.balance ? 190 : 0) + rows * 150 + model.totals.length * 80 + model.footer.length * 44 + termsH + (model.asOf ? 44 : 0);
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const c = canvas.getContext('2d'); if (!c) throw new Error('canvas unavailable');
  c.direction = rtl ? 'rtl' : 'ltr'; c.textBaseline = 'alphabetic';
  c.fillStyle = '#FFFFFF'; c.fillRect(0, 0, W, H);
  c.fillStyle = '#004335'; c.fillRect(0, 0, W, 170);
  c.fillStyle = '#B8892F'; c.fillRect(0, 170, W, 8);
  // كل الإحداثيات مكتوبة للتخطيط العربي (RTL). الإنجليزي نفس التخطيط متعاكس يمين/شمال.
  const X = (x: number) => rtl ? x : W - x, flip = (a: CanvasTextAlign): CanvasTextAlign => rtl || a === 'center' ? a : a === 'right' ? 'left' : 'right';
  const text = (t: string, x: number, y: number, size: number, color: string, weight = '400', align: CanvasTextAlign = 'right', max = W - 2 * PAD) => { const sp = splitIsolate(t, rtl ? 'rtl' : 'ltr'); t = sp.text; c.direction = sp.dir; let sz = size; c.font = weight + ' ' + sz + 'px ' + FONT; while (sz > 18 && c.measureText(t).width > max) { sz -= 2; c.font = weight + ' ' + sz + 'px ' + FONT; } c.fillStyle = color; c.textAlign = flip(align); c.fillText(t, X(x), y); c.direction = rtl ? 'rtl' : 'ltr'; };
  // اللوجو شفاف (كريمي وذهبي): بيترسم مباشرة على الشريط الأخضر بنسبته الأصلية، من غير مربع أبيض
  const LH = 136, LW = logo ? Math.round(LH * (logo.naturalWidth || 1) / (logo.naturalHeight || 1)) : 0;
  if (logo) c.drawImage(logo, rtl ? W - PAD - LW : PAD, 17, LW, LH);
  if (model.academy && !(logo && model.logoHasName)) text(model.academy, W - PAD - (logo ? LW + 16 : 0), 100, 50, '#FFFFFF', '700', 'right', W - 2 * PAD - LW - 360);
  text(model.title, PAD, 100, 40, '#F1D9A0', '700', 'left', 340);
  let y = 250;
  if (model.balance) {
    const b = model.balance;
    if (b.voidNotice) {
      // م219: ختم «ملغاة» أحمر في رأس الصورة تحت العنوان، وإشعار الإلغاء بخط أكبر بيلتف على سطرين-تلاتة بدل ما يتصغّر (المعاينة 306px كانت بتنزّله لـ ~7px).
      const chipW = 170, chipX = rtl ? PAD : W - PAD - chipW;
      c.fillStyle = '#B42318'; c.beginPath(); c.roundRect(chipX, 116, chipW, 44, 22); c.fill();
      text(b.pill, rtl ? chipX + chipW / 2 : W - (chipX + chipW / 2), 148, 30, '#FFFFFF', '700', 'center', chipW - 24);
      const SZ = 38, MAXW = W - 2 * PAD - 48; c.font = '700 ' + SZ + 'px ' + FONT;
      const words = b.voidNotice.replace(/\u2066[^\u2069]*\u2069/g, m => m.replace(/ /g, '\u00a0')).split(' '), lines: string[] = [];
      let cur = ''; for (const w of words) { const nx = cur ? cur + ' ' + w : w; if (cur && c.measureText(nx.replace(/[\u2066-\u2069]/g, '')).width > MAXW) { lines.push(cur); cur = w; } else cur = nx; } if (cur) lines.push(cur);
      const LHT = 50, boxH = Math.min(190, 36 + lines.length * LHT);
      c.fillStyle = '#F3F4F6'; c.beginPath(); c.roundRect(PAD, 200, W - 2 * PAD, boxH, 16); c.fill();
      lines.forEach((ln, i) => text(ln, W / 2, 200 + 22 + SZ + i * LHT, SZ, '#374151', '700', 'center', W));
    }
    else {
      c.fillStyle = '#E6F3EE'; c.beginPath(); c.roundRect(PAD, 200, W - 2 * PAD, 150, 16); c.fill();
      text(b.amountLabel, W - PAD - 24, 246, 28, '#5A6B66'); text(ltr(b.amount), W - PAD - 24, 312, 56, '#004335', '700', 'right', 520);
      text(b.dueLabel, PAD + 24, 246, 26, '#5A6B66', '400', 'left', 300); text(b.due, PAD + 24, 290, 30, '#172B26', '700', 'left', 300);
      text(b.pill + (b.overdue ? ' · ' + b.overdue : ''), PAD + 24, 332, 26, b.overdue ? '#B42318' : '#004335', '700', 'left', 360);
    }
    y = 400;
  }
  text(L.billedTo, W - PAD, y, 28, '#5A6B66'); y += 50;
  text(iso(model.family), W - PAD, y, 44, '#172B26', '700', 'right', 960); y += 56;
  text(L.reference, W - PAD, y, 28, '#5A6B66'); text(ltr(model.reference), W - PAD - VO, y, 32, '#172B26', '700', 'right', 600); y += 44;
  text(L.issued, W - PAD, y, 28, '#5A6B66'); text(model.issued, W - PAD - VO, y, 30, '#172B26', '600', 'right', 600); y += 44;
  if (!model.balance) { text(L.due, W - PAD, y, 28, '#5A6B66'); text(model.due, W - PAD - VO, y, 30, '#172B26', '600', 'right', 600); y += 44; } // مع بطاقة الرصيد التاريخ فيها
  text(L.period, W - PAD, y, 28, '#5A6B66'); text(model.period, W - PAD - VO, y, 30, '#172B26', '600', 'right', 640 - VO + 220); y += 30;
  c.fillStyle = '#E3E8E6'; c.fillRect(PAD, y, W - 2 * PAD, 2); y += 60;
  for (const r of model.lines) {
    text(iso(r.label), W - PAD, y, 34, '#172B26', '700', 'right', 640); text(ltr(r.value), PAD, y, 34, '#172B26', '700', 'left', 340);
    if (r.sub) text(iso(r.sub), W - PAD, y + 40, 28, '#5A6B66', '400', 'right', 700);
    text(L.price, W - PAD, y + 84, 26, '#5A6B66'); text(ltr(r.price ?? ''), W - PAD - 90, y + 84, 26, '#172B26', '500', 'right', 260);
    if (r.discount) { text(L.discount, W - PAD - 400, y + 84, 26, '#5A6B66', '400', 'right', DV - 400 - 6); text(ltr(r.discount), W - PAD - DV, y + 84, 26, '#172B26', '500', 'right', 260); }
    y += 150;
  }
  c.fillStyle = '#E3E8E6'; c.fillRect(PAD, y - 60, W - 2 * PAD, 2);
  for (const r of model.totals) {
    const big = !!r.strong;
    if (big) { c.fillStyle = '#E6F3EE'; c.beginPath(); c.roundRect(PAD - 16, y - 34, W - 2 * PAD + 32, 84, 14); c.fill(); }
    text(r.label, W - PAD, y + 20, big ? 40 : 32, big ? '#004335' : '#172B26', big ? '700' : '400', 'right', 600);
    text(ltr(r.value), PAD, y + 20, big ? 48 : 34, big ? '#004335' : '#172B26', big ? '700' : '500', 'left', 400);
    y += 80;
  }
  y += 20;
  // بلوك الشروط والأحكام فوق الفوتر: بيطلع في الصورة وفي الطباعة/PDF (الـPDF صورة الفاتورة نفسها).
  if (model.terms.items.length) {
    text(model.terms.title, W - PAD, y + 6, 30, '#172B26', '700', 'right');
    y += 46;
    const maxW = W - 2 * PAD - 30, textW = maxW - 26;
    for (const item of model.terms.items) {
      const words = item.split(' '); let line = '', first = true;
      // النقطة مرة واحدة لكل بند على هامش بدايته (يمين RTL / شمال LTR)، والنص بيتزح 26px.
      // سطور التكملة بتطلع من غير نقطة — قبل كده كل سطر ملفوف كان بياخد نقطة فالبند الواحد كان بيتقري بنود.
      const flush = () => {
        if (!line) return;
        if (first) {
          first = false;
          c.direction = rtl ? 'rtl' : 'ltr'; c.font = '400 24px ' + FONT; c.fillStyle = '#5A6B66';
          c.textAlign = rtl ? 'right' : 'left'; c.fillText('•', rtl ? W - PAD : PAD, y);
        }
        text(line, W - PAD - 26, y, 24, '#5A6B66', '400', 'right', textW);
        y += 34; line = '';
      };
      for (const w of words) {
        const cand = line ? line + ' ' + w : w;
        c.font = '400 24px ' + FONT;
        if (line && c.measureText(cand).width > textW) { flush(); line = w; } else line = cand;
      }
      flush();
    }
    y += 18;
  }
  for (const f of model.footer) {
    if (!f.icon) { text(iso(f.text), W / 2, y, f.title ? 26 : 26, f.title ? '#172B26' : '#5A6B66', f.title ? '700' : '400', 'center'); y += 44; continue; }
    // أيقونة + نص في مجموعة واحدة متوسطة السطر
    const sp = splitIsolate(f.text, rtl ? 'rtl' : 'ltr'); c.direction = sp.dir; c.font = '400 26px ' + FONT; const tw = Math.min(c.measureText(sp.text).width, W - 2 * PAD - ICON - 16), total = ICON + 14 + tw, x0 = (W - total) / 2;
    drawIcon(c, f.icon, x0, y - ICON + 6);
    c.font = '400 26px ' + FONT; c.fillStyle = '#5A6B66'; c.textAlign = 'left'; c.fillText(sp.text, x0 + ICON + 14, y, W - 2 * PAD - ICON - 16); c.direction = rtl ? 'rtl' : 'ltr';
    y += 44;
  }
  if (model.asOf) { text(model.asOf, W / 2, y, 24, '#5A6B66', '400', 'center'); y += 44; }
  // قص الفراغ الزيادة تحت آخر سطر
  const out = document.createElement('canvas'); out.width = W; out.height = Math.min(H, y + 30);
  const o = out.getContext('2d'); if (!o) throw new Error('canvas unavailable'); o.drawImage(canvas, 0, 0);
  return await new Promise<Blob>((res, rej) => out.toBlob(b => b ? res(b) : rej(new Error('encode failed')), 'image/png'));
}

/** مشاركة الملف الفعلي لو المتصفح بيدعمها، وإلا تنزيل. الإلغاء مش خطأ. مفيش ادعاء إن الرسالة اتسلمت. */
export async function shareOrDownload(blob: Blob, name: string, mime = 'image/png'): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([blob], name, { type: mime });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files: [file] })) {
    try { await nav.share({ files: [file] }); return 'shared'; }
    catch (e) { if ((e as DOMException)?.name === 'AbortError') return 'cancelled'; }
  }
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'downloaded';
}
