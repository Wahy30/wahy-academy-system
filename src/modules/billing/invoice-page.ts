// صفحة الفاتورة (التصميم المقفول #18) — قرار أحمد (رِلي المنسق 1:40 ص، 4 Dec 2026).
// قراءة واحدة بترجع المستند + الدفعات + الإشعارات + أرصدة الأسرة + أهلية كل فعل محسوبة على السيرفر،
// عشان الشاشة ما تحتاجش تلف على أكتر من مصدر وتقرر الأهلية بنفسها (الخادم هو الحكم، والفعل غير المؤهل بيتعطّل بسبب آمن).
// الصلاحيات: billing.read للمستند (زي شاشة الفاتورة الحالية)، وbilling.recordPayment لبيانات الفلوس،
// billing.voidInvoice للإلغاء/الإرجاع، billing.readLedger للقيود، billing.notes للملاحظات. الفعل غير المصرّح به مبيتبعتش أصلاً.
import { ApiError } from '../../contracts/api';
import { scopeFor, type Permission } from '../../contracts/permissions';
import { ulid } from '../../shared/ulid';
import type { Ctx } from './service';
import { invoiceDocument } from './service';
import { invalid, isId } from './validation';
import { readInvoiceActivity } from './ledger-audit';
import { readInvoiceReview } from './invoice-reviews';
import { familyNameStates } from '../families/queries';
import { firstReturnGuard, RETURN_GUARD_MESSAGES } from './finance-invoice';
import { draftIssueBlock } from './invoice-issuance';

export interface ActionView { visible: boolean; allowed: boolean; reason?: string }
type Actions = Record<'edit_draft' | 'confirm_draft' | 'cancel_draft' | 'record_payment' | 'apply_credit' | 'credit_note' | 'return_to_draft' | 'preview' | 'note' | 'ledger' | 'review', ActionView>;

const PAYMENTS_SQL = `SELECT p.id,p.reference,p.paid_at,p.amount,p.currency,p.kind,
  EXISTS(SELECT 1 FROM payment_reversals r JOIN payment_reversal_receipts s ON s.id=r.id WHERE r.payment_id=p.id) AS reversed
  FROM payment_allocations a JOIN payments p ON p.id=a.payment_id
  WHERE a.invoice_id=?1 AND a.deleted_at IS NULL AND p.deleted_at IS NULL
  ORDER BY p.paid_at,p.id LIMIT 200`;
const CREDIT_NOTES_SQL = `SELECT n.id,n.reference,n.amount,n.currency,n.reason_code,n.created_at,n.created_by,h.status,h.debt_reduction,h.credit_amount
  FROM credit_notes n JOIN credit_note_history h ON h.note_id=n.id AND h.version=(SELECT MAX(x.version) FROM credit_note_history x WHERE x.note_id=n.id)
  WHERE n.invoice_id=?1 ORDER BY n.created_at,n.id LIMIT 50`;
const LOTS_SQL = `SELECT l.id,l.source_type,l.source_id,l.currency,l.original_amount,l.balance,COALESCE((SELECT c.created_at FROM credit_ledger c WHERE c.id=l.id),'') AS created_at,
  COALESCE((SELECT SUM(a.amount) FROM refund_approvals a WHERE a.credit_lot_id=l.id AND NOT EXISTS(SELECT 1 FROM refunds r WHERE r.approval_id=a.id) AND NOT EXISTS(SELECT 1 FROM refund_approval_cancellations c WHERE c.approval_id=a.id)),0) AS reserved
  FROM credit_balance_lots l WHERE l.family_id=?1 AND l.currency=?2 ORDER BY l.id LIMIT 201`;
const MANAGED_SQL = "SELECT 1 FROM invoice_draft_history h WHERE h.invoice_id=?1 AND h.status='confirmed' AND NOT EXISTS(SELECT 1 FROM invoice_draft_history x WHERE x.draft_id=h.draft_id AND x.version=3)";
const PENDING_REQUEST_SQL = "SELECT 1 FROM payment_request_allocations a JOIN payment_requests r ON r.id=a.request_id WHERE a.invoice_id=?1 AND a.deleted_at IS NULL AND r.deleted_at IS NULL AND r.status='pending' LIMIT 1";
// P10-تكملة (QA المرحلة 2): اسم كاتب الملاحظة لازم يظهر في السجل، مش الوقت بس.
const INVOICE_NOTES_SQL = "SELECT n.id,n.body,n.created_by,u.name AS created_by_name,n.created_at FROM invoice_notes n LEFT JOIN users u ON u.id=CASE WHEN n.created_by LIKE 'user:%' THEN substr(n.created_by,6) ELSE n.created_by END WHERE n.invoice_id=?1 ORDER BY n.created_at DESC,n.id DESC LIMIT 50";
const CONFIRMED_NOTE_SQL = "SELECT 1 FROM credit_notes n WHERE n.invoice_id=?1 AND (SELECT h.status FROM credit_note_history h WHERE h.note_id=n.id ORDER BY h.version DESC LIMIT 1)='confirmed' LIMIT 1";
const CREDIT_APPLICATION_SQL = 'SELECT 1 FROM credit_applications WHERE invoice_id=?1 LIMIT 1';
const PAYMENT_LINK_SQL = "SELECT 1 FROM payment_links WHERE invoice_id=?1 AND status IN ('creating','open','cancelling') AND deleted_at IS NULL LIMIT 1";
// المسودة البديلة: صف reissue في سجل التدقيق بيربط الفاتورة الأصلية بالبديلة (نفس اللي بيتعرض في السجل).
const REPLACEMENT_SQL = "SELECT json_extract(after_json,'$.draft_id') AS draft_id FROM audit_log WHERE entity='invoices' AND entity_id=?1 AND action='reissue' AND json_extract(after_json,'$.draft_id') IS NOT NULL ORDER BY at DESC,id DESC LIMIT 1";
const LOCKED_PERIOD_SQL = 'SELECT 1 FROM period_locks WHERE period IN (substr(?1,1,7),substr(?2,1,7),substr(?3,1,7)) LIMIT 1';
const DRAFT_SQL = `SELECT d.id,d.family_id,d.reference,d.period_start,d.period_end,d.due_date,d.invoice_date,d.currency,d.subtotal,d.discount_total,d.total,
  (SELECT st.status FROM invoice_draft_state st WHERE st.draft_id=d.id) AS status,
  (SELECT c2.invoice_id FROM invoice_draft_history c2 JOIN invoice_drafts d2 ON d2.id=c2.draft_id WHERE c2.status='confirmed' AND d2.root_id=d.root_id ORDER BY c2.created_at ASC,c2.id ASC LIMIT 1) AS origin_invoice_id
  FROM invoice_drafts d WHERE d.id=?1`;
const DRAFT_LINES_SQL = `SELECT l.subscription_id,l.amount,l.line_discount AS discount_amount,c.name AS child_name,p.key AS package_key
  FROM invoice_draft_lines l LEFT JOIN subscriptions s ON s.id=l.subscription_id LEFT JOIN children c ON c.id=s.child_id LEFT JOIN packages p ON p.id=s.package_id
  WHERE l.draft_id=?1 ORDER BY l.created_at,l.id`;

/** دور المستخدم الحالي + هل عنده الصلاحية على مستوى كل الحسابات (نفس مصدر باقي شاشات الحسابات). */
function grants(ctx: Ctx) {
  const p = ctx.auth.principal;
  const user = p.kind === 'user';
  const role = user ? p.role : null;
  const scope = (perm: Permission) => (role ? scopeFor(role, perm) : null);
  // قرار 5 ديسمبر 2026 (فحص QA للمحاسب): كل بوابات صفحة الفاتورة على الصلاحية بس، مش على اسم الدور —
  // المحاسب عنده billing.readLedger/billing.notes من المصفوفة المعتمدة وكان السجل بيبان له فاضي.
  return {
    role,
    read: ctx.auth.permission === 'billing.read' && ctx.auth.scope === 'all',
    // قراءة الفلوس (مدفوعات/إشعارات/أرصدة) بتتبع billing.read نفسها، مش صلاحية تسجيل الدفع:
    // المحاسب بيقرأ كل حاجة مالية من غير ما يمسك فلوس (قرار أحمد 5 ديسمبر).
    moneyRead: scope('billing.read') === 'all',
    review: scope('billing.review') === 'all',
    finance: scope('billing.read') === 'all' && scope('billing.recordPayment') === 'all',
    // قرار المنسق 5 ديسمبر (تصميم، مش فتح صلاحية): تسجيل الدفعات للمالك والإدارة بس — الخدمة بترفض أي دور تاني
    // (service.ts record)، فالمصفوفة متسقة مع الكود والزر يختفي بدل ما يفشل بعد الضغط.
    canRecordPayment: scope('billing.read') === 'all' && scope('billing.recordPayment') === 'all' && (ctx.auth.principal.kind !== 'user' || ctx.auth.principal.role === 'owner' || ctx.auth.principal.role === 'admin'),
    voidInvoice: scope('billing.voidInvoice') === 'all',
    ledger: scope('billing.readLedger') === 'all',
    notes: scope('billing.notes') === 'all',
  };
}

const hidden: ActionView = { visible: false, allowed: false };
const show = (allowed: boolean, reason?: string): ActionView => ({ visible: true, allowed, ...(allowed || !reason ? {} : { reason }) });

/** سبب آمن بالعربي: بيتقال للموظف من غير ما يكشف بيانات مالية أو داخلية. */
const REASONS = {
  draftOnly: 'الإجراء ده على المسودة بس.',
  issuedOnly: 'الإجراء ده على الفاتورة الصادرة بس.',
  // نفس تسمية قاموس الحالة (settlementLabels.paid = «مسددة») عشان مفيش صياغة موازية في الشاشة.
  settled: 'الفاتورة مسددة.',
  void: 'الفاتورة ملغاة.',
  noPermission: 'الإجراء مش متاح لحسابك.',
  moneyLinked: 'فيه دفعة لسه محسوبة على الفاتورة. لو عندك الصلاحية، افتح «المدينون المتأخرون» واختار «عكس دفعة». لو مش متاحة لحسابك، راجع المالك.',
  pendingRequest: RETURN_GUARD_MESSAGES.pendingRequest,
  creditLinked: 'عليها إشعار دائن أو رصيد مطبّق؛ لازم يتصلح الأول.',
  paymentLink: RETURN_GUARD_MESSAGES.paymentLink,
  locked: RETURN_GUARD_MESSAGES.lockedPeriod,
  noCredit: 'مفيش رصيد متاح للتطبيق على الفاتورة دي.',
  notManaged: 'الفاتورة مش مُدارة من النظام، فالإجراءات المالية مقفولة.',
  alreadyReviewed: 'الفاتورة دي اتراجعت خلاص.',
} as const;

type ChatterItem = { kind: 'event' | 'note'; id: string; at: string } & Record<string, unknown>;
/** تيار واحد للأحداث والملاحظات: الأحدث الأول، بحد 50، ومن غير أي عنصر محجوب عن القارئ. */
function chatterOf(activity: Record<string, unknown>[] | null, notes: { id: string; body: string; created_by: string; created_by_name?: string | null; created_at: string }[] | null): ChatterItem[] {
  const items: ChatterItem[] = [];
  for (const e of activity ?? []) items.push({ kind: 'event', ...e, id: String(e['id']), at: String(e['at']) });
  for (const n of notes ?? []) items.push({ kind: 'note', id: n.id, at: n.created_at, body: n.body, created_by: n.created_by, created_by_name: n.created_by_name ?? null });
  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1)).slice(0, 50);
}

/** صفحة المسودة: نفس شكل صفحة الفاتورة (مستند + أهلية كل فعل + شاتر) عشان الشاشة تشتغل عليها بنفس الكود. */
async function readDraftPage(ctx: Ctx, id: string, base: { status: string; invoice_id: string | null; family_id: string; reference: string | null }) {
  const g = grants(ctx);
  const d = await ctx.db.prepare(DRAFT_SQL).bind(id).first<{ id: string; family_id: string; reference: string | null; period_start: string; period_end: string; due_date: string; invoice_date: string | null; currency: string; subtotal: number; discount_total: number; total: number; status: string | null; origin_invoice_id: string | null }>();
  if (!d) throw new ApiError('not_found', 'invoice not found');
  const p = ctx.auth.principal, human = p.kind === 'user';
  const fam = human ? (await familyNameStates(ctx.db, [d.family_id])).get(d.family_id) : undefined;
  const status = d.status ?? base.status;
  const lines = (await ctx.db.prepare(DRAFT_LINES_SQL).bind(id).all<{ subscription_id: string; amount: number; discount_amount: number; child_name: string | null; package_key: string | null }>()).results
    .map(l => ({ ...l, child_name: human ? (l.child_name === '[REDACTED]' ? 'مخفي بطلب صاحبه' : l.child_name) : null }));
  const open = status === 'draft' || status === 'returned';
  // QA 5 ديسمبر: منع الإصدار يتقال قبل الضغط، بس لما المنع مؤكد بنفس قاعدة الإصدار.
  const issueBlock = g.finance && open ? await draftIssueBlock(ctx.db, d.id) : null;
  const actions: Actions = {
    edit_draft: g.finance ? (open ? show(true) : show(false, REASONS.draftOnly)) : hidden,
    confirm_draft: g.finance ? (open ? (issueBlock ? show(false, issueBlock) : show(true)) : show(false, REASONS.draftOnly)) : hidden,
    cancel_draft: g.finance ? (open ? show(true) : show(false, REASONS.draftOnly)) : hidden,
    record_payment: hidden, apply_credit: hidden, credit_note: hidden, return_to_draft: hidden, preview: hidden,
    note: hidden, // الملاحظات على الفواتير الصادرة بس؛ مسار الكتابة بيرفض المسودة، فالمحرر ميظهرش أصلاً
    ledger: g.ledger ? show(true) : hidden,
    review: hidden, // المراجعة على الفاتورة الصادرة بس، مش على المسودة
  };
  const notes = g.notes ? (await ctx.db.prepare(INVOICE_NOTES_SQL).bind(d.origin_invoice_id ?? id).all<{ id: string; body: string; created_by: string; created_by_name: string | null; created_at: string }>()).results : null;
  const activity = g.ledger && d.origin_invoice_id ? (await readInvoiceActivity(ctx, d.origin_invoice_id, 30)).events : null;
  return {
    draft: { ...d, status, family_name: human ? fam?.name ?? null : null, family_name_state: human ? fam?.state ?? 'unknown' : 'restricted', lines, returned: status === 'returned', origin_invoice_id: d.origin_invoice_id },
    actions, managed: false, pending_request: false, payments: null, credit_notes: null, balances: null, notes, activity, chatter: chatterOf(activity, notes),
  };
}

export async function readInvoicePage(ctx: Ctx, id: string) {
  if (!isId(id)) return invalid('invalid invoice id');
  const doc = await invoiceDocument(ctx, id);
  if ('draft' in doc) return readDraftPage(ctx, id, doc.draft!);
  const g = grants(ctx), inv = doc.invoice, status = inv.status;
  const issued = status === 'open' || status === 'partial' || status === 'paid';
  const managed = !!(await ctx.db.prepare(MANAGED_SQL).bind(id).first());
  const pendingRequest = !!(await ctx.db.prepare(PENDING_REQUEST_SQL).bind(id).first());
  const creditLinked = !!(await ctx.db.prepare(CONFIRMED_NOTE_SQL).bind(id).first()) || !!(await ctx.db.prepare(CREDIT_APPLICATION_SQL).bind(id).first());
  const locked = !!(await ctx.db.prepare(LOCKED_PERIOD_SQL).bind(inv.period_start, inv.period_end, inv.due_date).first());
  const paymentLink = !!(await ctx.db.prepare(PAYMENT_LINK_SQL).bind(id).first());
  const replacement = (await ctx.db.prepare(REPLACEMENT_SQL).bind(id).first<{ draft_id: string }>())?.draft_id ?? null;
  const paid = doc.paid_amount, creditApplied = doc.credit_applied, noteReduction = doc.credit_note_reduction, remaining = doc.remaining;
  const noMoney = paid === 0 && creditApplied === 0 && noteReduction === 0;

  const payments = g.moneyRead ? (await ctx.db.prepare(PAYMENTS_SQL).bind(id).all<{ id: string; reference: string | null; paid_at: string; amount: number; currency: string; kind: string; reversed: number }>()).results.map(p => ({ ...p, reversed: p.reversed === 1 })) : null;
  const creditNotes = g.moneyRead ? (await ctx.db.prepare(CREDIT_NOTES_SQL).bind(id).all().then(r => r.results)) : null;
  // الأرصدة: لكل لوت — الرصيد، المحجوز (موافقة استرجاع قائمة لم تُنفّذ ولم تُلغَ)، والمتاح بعده. مفيش جمع بين عملات.
  let balances: { currency: string; balance: number | null; reserved: number | null; available: number | null; max_apply: number | null; lots: Record<string, unknown>[] } | null = null;
  if (g.moneyRead) {
    const lots = (await ctx.db.prepare(LOTS_SQL).bind(inv.family_id, inv.currency).all<{ id: string; source_type: string; source_id: string; currency: string; original_amount: number; balance: number; reserved: number; created_at: string }>()).results;
    const noteIds = lots.filter(l => l.source_type === 'credit_note').map(l => l.source_id);
    const revIds = lots.filter(l => l.source_type === 'payment_reversal').map(l => l.source_id);
    const noteRef = new Map<string, string | null>(noteIds.length ? (await ctx.db.prepare('SELECT id,reference FROM credit_notes WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(noteIds)).all<{ id: string; reference: string | null }>()).results.map(r => [r.id, r.reference]) : []);
    const payRef = new Map<string, string | null>(revIds.length ? (await ctx.db.prepare('SELECT r.id AS reversal_id,p.reference AS reference FROM payment_reversals r LEFT JOIN payments p ON p.id=r.payment_id WHERE r.id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(revIds)).all<{ reversal_id: string; reference: string | null }>()).results.map(r => [r.reversal_id, r.reference]) : []);
    const safe = lots.every(l => Number.isSafeInteger(l.balance) && Number.isSafeInteger(l.reserved) && l.balance >= 0 && l.reserved >= 0 && l.reserved <= l.balance);
    const balance = safe ? lots.reduce((s, l) => s + l.balance, 0) : null;
    const reserved = safe ? lots.reduce((s, l) => s + l.reserved, 0) : null;
    const available = balance !== null && reserved !== null ? balance - reserved : null;
    const maxApply = available !== null && typeof remaining === 'number' && remaining > 0 ? Math.min(available, remaining) : null;
    balances = {
      currency: inv.currency, balance, reserved, available, max_apply: maxApply,
      lots: lots.map(l => ({ id: l.id, source_type: l.source_type, reference: l.source_type === 'credit_note' ? noteRef.get(l.source_id) ?? null : payRef.get(l.source_id) ?? null, original_amount: l.original_amount, balance: l.balance, reserved: l.reserved, available: l.balance - l.reserved, created_at: l.created_at })), // إضافة بس: تاريخ الرصيد لشاشة «أرصدة متاحة»
    };
    // قرار أحمد: بيانات رصيد غير صالحة = «غير متاح» (null) وتتعطّل الأفعال، مش أصفار.
    if (!safe) balances = { currency: inv.currency, balance: null, reserved: null, available: null, max_apply: null, lots: [] };
  }

  const review = await readInvoiceReview(ctx, id);
  const returnBlock = issued && status !== 'paid' && managed ? (await firstReturnGuard(ctx.db, id)) ?? (locked ? REASONS.locked : null) : null;
  const actions: Actions = {
    edit_draft: hidden,
    confirm_draft: hidden,
    cancel_draft: hidden,
    record_payment: g.finance && g.canRecordPayment ? (issued && status !== 'paid' && managed ? show(true) : show(false, status === 'void' ? REASONS.void : status === 'paid' ? REASONS.settled : REASONS.notManaged)) : hidden,
    apply_credit: g.finance ? (issued && status !== 'paid' && managed && (balances?.max_apply ?? 0) > 0 ? show(true) : show(false, status === 'void' ? REASONS.void : status === 'paid' ? REASONS.settled : !managed ? REASONS.notManaged : REASONS.noCredit)) : hidden,
    credit_note: g.finance ? (issued && managed ? show(true) : show(false, status === 'void' ? REASONS.void : REASONS.notManaged)) : hidden,
    // DEF-2: نفس الحراسات بنفس الترتيب اللي السيرفر بيرفض بيه (firstReturnGuard)، فالسبب المعروض هو السبب اللي هيظهر فعلًا.
    return_to_draft: g.voidInvoice ? (issued && status !== 'paid' && managed && returnBlock === null ? show(true) : show(false, status === 'void' ? REASONS.void : status === 'paid' ? REASONS.settled : !managed ? REASONS.notManaged : returnBlock ?? REASONS.moneyLinked)) : hidden,
    preview: g.read ? show(true) : hidden,
    note: g.notes ? show(true) : hidden,
    ledger: g.ledger ? show(true) : hidden,
    review: g.review ? (issued && !review ? show(true) : show(false, status === 'void' ? REASONS.void : review ? REASONS.alreadyReviewed : REASONS.issuedOnly)) : hidden,
  };
  const notes = g.notes ? (await ctx.db.prepare(INVOICE_NOTES_SQL).bind(id).all<{ id: string; body: string; created_by: string; created_by_name: string | null; created_at: string }>()).results : null;
  // الشاتر: أحداث المستند من audit_log (بفلتر الكيان) + الملاحظات الداخلية، لمن عنده قراءة القيد.
  const activity = g.ledger ? (await readInvoiceActivity(ctx, id, 30)).events : null;
  // الشاتر الموحّد: أحداث المستند + الملاحظات في تيار واحد مرتب بالأحدث. المحجوب كليًا لا يُعدّ ولا يظهر،
  // والحد الأقصى 50 عنصر، والملاحظة تظهر بنصها لمن عنده billing.notes بس.
  // QA 5 ديسمبر 2026: تاريخ الفاتورة وتاريخ الترحيل لازم يبانوا في القراءة، مش في التأكيد بس.
  const dates = await ctx.db.prepare("SELECT i.invoice_date,(SELECT j.posting_date FROM journal_entries j WHERE j.source_type='invoice' AND j.source_id=i.id AND j.posting_kind='issue' AND j.status='posted') AS posting_date FROM invoices i WHERE i.id=?1").bind(id).first<{ invoice_date: string | null; posting_date: string | null }>();
  return { ...doc, invoice: { ...inv, invoice_date: dates?.invoice_date ?? null, posting_date: dates?.posting_date ?? null }, posting_date: dates?.posting_date ?? null, actions, managed, pending_request: pendingRequest, replacement_draft_id: replacement, returned: replacement !== null && status === 'void', payments, credit_notes: creditNotes, balances, notes, activity, chatter: chatterOf(activity, notes), review };
}

/** ملاحظة داخلية على الفاتورة: صلاحية billing.notes مستقلة — مش لازم معاها أي صلاحية فلوس. append-only ومسجّلة في audit_log. */
export async function addInvoiceNote(ctx: Ctx, id: string, input: unknown) {
  const g = grants(ctx);
  if (!g.notes) throw new ApiError('forbidden', 'invoice notes require the notes permission');
  if (!isId(id)) return invalid('invalid invoice id');
  const body = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>).body : undefined;
  const text = typeof body === 'string' ? body.trim() : '';
  if (!text || Array.from(text).length > 2000) return invalid('note body must be 1..2000 characters');
  const inv = await ctx.db.prepare('SELECT id FROM invoices WHERE id=?1 AND deleted_at IS NULL').bind(id).first();
  if (!inv) throw new ApiError('not_found', 'invoice not found');
  const noteId = ulid(), at = ctx.now.toISOString();
  ctx.tx.run('INSERT INTO invoice_notes(id,invoice_id,body,created_by,created_at) VALUES(?1,?2,?3,?4,?5)', [noteId, id, text, ctx.tx.actor, at], { entity: 'invoice_notes', entityId: noteId, action: 'create', after: { invoice_id: id } });
  await ctx.tx.commit();
  return { note_id: noteId, created_at: at };
}


const LEDGER_ENTRIES_SQL = `SELECT j.id,j.posting_date,j.currency,j.posting_kind,j.source_type,j.status,
  COALESCE((SELECT SUM(l.debit) FROM journal_lines l WHERE l.entry_id=j.id),0) AS amount
  FROM journal_entries j
  WHERE j.status='posted' AND (
    (j.source_type='invoice' AND j.source_id=?1)
    OR (j.source_type='payment' AND j.source_id IN (SELECT a.payment_id FROM payment_allocations a WHERE a.invoice_id=?1 AND a.deleted_at IS NULL))
    OR (j.source_type='credit_note' AND j.source_id IN (SELECT n.id FROM credit_notes n WHERE n.invoice_id=?1))
  ) ORDER BY j.posting_date DESC,j.id DESC LIMIT 100`;
const LEDGER_LINES_SQL = `SELECT l.entry_id,l.debit,l.credit,a.code AS account_code,a.number AS account_number,a.label AS account_label
  FROM journal_lines l LEFT JOIN ledger_accounts a ON a.id=l.account_id
  WHERE l.entry_id IN (SELECT value FROM json_each(?1)) ORDER BY l.entry_id,l.id`;

/** تبويب «القيود»: قيود الفاتورة نفسها + قيود دفعاتها وإشعاراتها. محتاج billing.readLedger (نفس بوابة الشاتر). */
export async function readInvoiceLedger(ctx: Ctx, id: string) {
  const g = grants(ctx);
  if (!g.ledger) throw new ApiError('forbidden', 'ledger read requires billing.readLedger');
  if (!isId(id)) return invalid('invalid invoice id');
  const inv = await ctx.db.prepare('SELECT id FROM invoices WHERE id=?1 AND deleted_at IS NULL').bind(id).first();
  if (!inv) throw new ApiError('not_found', 'invoice not found');
  const entries = (await ctx.db.prepare(LEDGER_ENTRIES_SQL).bind(id).all<{ id: string; posting_date: string; currency: string; posting_kind: string; source_type: string; status: string; amount: number }>()).results;
  const lines = entries.length ? (await ctx.db.prepare(LEDGER_LINES_SQL).bind(JSON.stringify(entries.map(e => e.id))).all<{ entry_id: string; debit: number; credit: number; account_code: string | null; account_number: string | null; account_label: string | null }>()).results : [];
  // اسم الحساب بس؛ كود الحساب معرّف داخلي وممنوع يظهر كبديل.
  return { entries: entries.map(e => ({ ...e, lines: lines.filter(l => l.entry_id === e.id).map(({ entry_id, account_code, account_number, ...rest }) => ({ ...rest, account_number: account_number ?? null, account_label: rest.account_label && rest.account_label.trim() ? rest.account_label : null })) })) };
}
