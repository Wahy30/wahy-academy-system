import { useEffect, useMemo, useRef, useState } from 'react';
import { api, errorText, type Me } from '../../../../web/api';
import { formatDate, formatInstant } from '../../../../web/format';
import { ltrIsolate } from '../../../../web/components';
import { Money, RecordPaymentNote, UnavailableInline, noInvoiceReference, settlementLabels } from '../parts';
import { returnToDraft, validId, draftIssueFailure, canRecord } from '../client';
import { CONFIRM_CONFLICTS } from './client';
import { parseMinor } from '../money';
import { PACKAGE_LABELS } from '../../../subscriptions/keys';
import { actorDisplayName, describeEvent } from '../LedgerAudit';
import { OpenInvoice } from './OpenInvoice';
import { Chatter, type ChatterExtra } from '../../../chatter/ui/Chatter';

/**
 * صفحة الفاتورة (التصميم المقفول #18، مواصفة كودكس). كل الأرقام والأهلية من قراءة واحدة:
 * GET /billing/invoices/:id/page. الفعل غير المصرّح به مخفي، والمصرّح به غير المؤهل معطّل بسبب آمن.
 * الشارات: المستند «مسودة/صادرة/ملغاة/رجعت لمسودة»، والسداد «غير مسددة/مسددة جزئيًا/مسددة» (قاموس واحد).
 */
type Action = { visible: boolean; allowed: boolean; reason?: string };
type Line = { subscription_id: string; amount: number; discount_amount: number; child_name: string | null; package_key: string | null };
type DraftDoc = { id: string; family_id: string; reference: string | null; period_start: string; period_end: string; due_date: string; currency: 'USD' | 'EGP'; subtotal: number; discount_total: number; total: number; status: string; family_name: string | null; lines: Line[]; returned?: boolean; origin_invoice_id?: string | null };
type IssuedDoc = { invoice: { id: string; family_id: string; period_start: string; period_end: string; due_date: string; currency: 'USD' | 'EGP'; subtotal: number; discount_total: number; total: number; status: string }; reference?: string | null; family_name: string | null; paid_amount?: number | null; credit_applied?: number | null; credit_note_reduction?: number | null; remaining?: number | null; lines: Line[]; returned_as_credit?: number | null };
type Lot = { id: string; reference?: string | null; balance?: number; reserved?: number; available?: number; created_at?: string };
type LedgerView = { entries: { id: string; posting_date: string; posting_kind: string; source_type: string; currency: 'USD' | 'EGP'; amount: number; lines: { account_code: string | null; account_number?: string | null; account_label: string | null; debit: number; credit: number }[] }[] };
type PageData = (DraftDoc extends never ? never : { draft: DraftDoc } | IssuedDoc) & {
  actions: Record<string, Action>;
  balances: { currency: string; balance: number | null; reserved: number | null; available: number | null; max_apply: number | null; lots?: Lot[] } | null;
  payments: { id: string; reference: string | null; paid_at: string; amount: number; currency: 'USD' | 'EGP'; reversed: boolean }[] | null;
  credit_notes: { id: string; reference: string | null; amount: number; currency: 'USD' | 'EGP'; status: string; debt_reduction: number; credit_amount: number; created_by?: string | null }[] | null;
  chatter: ({ kind: 'event'; id: string; at: string; action?: string; actor?: string; actor_name?: string | null } | { kind: 'note'; id: string; at: string; body: string; created_by?: string; created_by_name?: string | null })[] | null;
  notes: { id: string; body: string; created_at: string }[] | null;
  review?: { invoice_id: string; reviewed_at: string; reviewed_by: string; reviewer_name: string | null; note: string | null } | null;
};

// P10-تكملة: كاتب الملاحظة بالاسم؛ معرّف خام ممنوع.
const noteAuthor = (c: { created_by_name?: string | null; created_by?: string }): string => c.created_by_name ?? (c.created_by ? 'مستخدم غير معروف' : 'النظام');
const DRAFT_LABELS: Record<string, string> = { draft: 'مسودة', returned: 'رجعت لمسودة', confirmed: 'صادرة', cancelled: 'ملغي', voided: 'ملغي', superseded: 'مستبدلة' };
const note = (v: number | null | undefined, currency: 'USD' | 'EGP') => (typeof v === 'number' ? <Money amount={v} currency={currency} /> : <UnavailableInline />);

export function InvoicePageScreen({ me, id, onClose, onEditDraft, onRecordPayment, onIssued }: { me: Me; id: string; onClose: () => void; onEditDraft?: (familyId: string, draftId: string) => void; onIssued?: (invoiceId: string) => void; onRecordPayment?: (invoice: { id: string; family_id: string; family_name?: string | null; currency: 'USD' | 'EGP' }) => void }) {
  const [data, setData] = useState<PageData | null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false), [flash, setFlash] = useState<string | null>(null), [reload, setReload] = useState(0);
  const saved = useRef(false);
  const [tab, setTab] = useState<'payments' | 'credit_notes' | 'ledger'>('payments'), [preview, setPreview] = useState(false), [returnOpen, setReturnOpen] = useState(false), [reason, setReason] = useState('');
  const [creditOpen, setCreditOpen] = useState(false), [creditLot, setCreditLot] = useState(''), [creditAmount, setCreditAmount] = useState('');
  const [cnOpen, setCnOpen] = useState(false), [cnAmount, setCnAmount] = useState(''), [cnReason, setCnReason] = useState(''), [cnData, setCnData] = useState<{ creditable: number; reasons: string[] | null } | null>(null);
  const [ledger, setLedger] = useState<LedgerView | null>(null), [ledgerError, setLedgerError] = useState(false);
  useEffect(() => { const ac = new AbortController(); setData(null); setError(null); (async () => {
    if (!validId(id)) { setError('فتح الصفحة دي مش متاح لحسابك. لو محتاج تستخدمها، راجع المالك.'); return; }
    try { const r = await api<PageData>('GET', '/billing/invoices/' + id + '/page', undefined, ac.signal); if (!ac.signal.aborted) setData(r); }
    catch (e) { if (!ac.signal.aborted) setError(saved.current ? 'التغيير اتحفظ، بس الصفحة ما اتحدّثتش. حدّث الصفحة، وما تكرّرش الإجراء.' : (e as { code?: string }).code === 'forbidden' ? 'فتح الصفحة دي مش متاح لحسابك. لو محتاج تستخدمها، راجع المالك.' : errorText(e)); }
  })(); return () => ac.abort(); }, [id, reload]);
  useEffect(() => {
    if (tab !== 'ledger' || ledger) return;
    const ac = new AbortController();
    (async () => { try { setLedger(await api('GET', '/billing/invoices/' + id + '/ledger', undefined, ac.signal)); } catch { if (!ac.signal.aborted) setLedgerError(true); } })();
    return () => ac.abort();
  }, [tab, id, ledger]);
  // R1 (QA 5 ديسمبر): الإصدار من صفحة المسودة لازم ينقل لصفحة الفاتورة الجديدة — مفيش إعادة تحميل لمسار المسودة بعد كده.
  const leaving = useRef(false);
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    if (busy) return; setBusy(true); setFlash('جارٍ التنفيذ…');
    try { await fn(); saved.current = true; setFlash(ok); if (!leaving.current) setReload(n => n + 1); }
    catch (e) { setFlash(errorText(e)); }
    finally { setBusy(false); }
  };
  const doc = data && 'draft' in data ? data.draft : data && 'invoice' in data ? data.invoice : null;
  const isDraft = !!(data && 'draft' in data);
  const currency = doc?.currency ?? 'USD';
  const ref0 = data && 'draft' in data ? data.draft.reference : data?.reference ?? null;
  const family = data && 'draft' in data ? data.draft.family_name : data?.family_name ?? null;
  const lines = useMemo(() => (isDraft ? (data as { draft: DraftDoc } | null)?.draft.lines : (data as IssuedDoc | null)?.lines) ?? [], [data, isDraft]);
  const actions = data?.actions ?? {};
  // الشاتر الموحد: نفس الخط الزمني اللي كان بيتعرض (سجل المراجعة + الملاحظات القديمة) بيتدمج مع صفوف الشاتر.
  // QA 5 ديسمبر: تاريخ الفاتورة منفصل عن تاريخ الترحيل (قرار الأغلبية 5) — الاتنين بيتعرضوا في بيانات المستند.
  const invoiceDate = (doc as { invoice_date?: string | null } | null)?.invoice_date ?? null;
  const postingDate = (data as { posting_date?: string | null } | null)?.posting_date ?? (data as { invoice?: { posting_date?: string | null } } | null)?.invoice?.posting_date ?? null;
  const chatterId = data && 'draft' in data ? data.draft.id : id;
  const chatterExtra = useMemo<ChatterExtra[]>(() => (data?.chatter ?? []).map(c => c.kind === 'note'
    ? { id: c.id, at: c.at, text: noteAuthor(c) + ' — ' + c.body, note: true }
    : { id: c.id, at: c.at, text: actorDisplayName(c as never) + ' — ' + describeEvent(c as never), note: false }), [data]);
  // أرصدة متاحة للأسرة: بس اللي ليه رصيد فعلي، والقسم كله بيختفي لو القائمة فاضية.
  const creditLots = (data?.balances?.lots ?? []).filter(l => typeof l.available === 'number' && l.available > 0);
  const btn = (key: string, label: string, onClick: () => void, cls = 'billing-secondary') => {
    const a = actions[key]; if (!a?.visible) return null;
    return <button type="button" className={cls} disabled={!a.allowed || busy} title={a.allowed ? undefined : a.reason} onClick={onClick}>{label}</button>;
  };
  const blocked = (key: string) => { const a = actions[key]; return a && a.visible && !a.allowed ? a.reason ?? 'الإجراء مش متاح حاليًا.' : null; };
  const docBadge = isDraft ? DRAFT_LABELS[(data as { draft: DraftDoc }).draft.status] ?? 'مسودة' : data?.invoice?.status === 'void' ? ((data as { returned?: boolean }).returned ? 'رجعت لمسودة' : 'ملغاة') : 'صادرة';
  const settleBadge = !isDraft && data?.invoice ? (data.invoice.status === 'void' ? 'لا ينطبق' : settlementLabels[data.invoice.status] ?? 'لا ينطبق') : 'لا ينطبق';
  const creditChip = !isDraft && data?.credit_notes?.some(n => n.status === 'confirmed');
  return <section className="invoice-route" aria-label="صفحة الفاتورة">
      {data && doc && <div className="invoice-actionbar">
        {isDraft && onEditDraft && doc && btn('edit_draft', 'تعديل المسودة', () => onEditDraft(doc.family_id, (data as { draft: DraftDoc }).draft.id), 'primary-action')}
        {isDraft && btn('confirm_draft', 'إصدار الفاتورة', () => void act(async () => {
          // نفس نصوص تعارض الإصدار اللي المعالج بيستخدمها: تعارض الفترة بيقول السبب الحقيقي مش «السجل ده موجود قبل كده».
          const r = await api<{ invoice_id?: unknown }>('POST', '/billing/invoice-drafts/' + (data as { draft: DraftDoc }).draft.id + '/confirm', {}, undefined, CONFIRM_CONFLICTS).catch((e: unknown) => { throw draftIssueFailure(e); });
          const newId = typeof r?.invoice_id === 'string' ? r.invoice_id : null;
          if (newId && validId(newId) && onIssued) { leaving.current = true; onIssued(newId); }
          return r;
        }, 'الفاتورة اتصدرت.'), 'primary-action')}
        {isDraft && btn('cancel_draft', 'إلغاء المسودة', () => void act(() => api('POST', '/billing/invoice-drafts/' + (data as { draft: DraftDoc }).draft.id + '/cancel', { reason_code: 'correction' }), 'المسودة اتلغت.'))}
        {!isDraft && onRecordPayment && canRecord(me) && btn('record_payment', 'تسجيل دفعة', () => onRecordPayment({ id, family_id: doc.family_id, family_name: family, currency }))}
        {!isDraft && btn('credit_note', 'إضافة إشعار دائن', () => { setCnOpen(true); void api<{ creditable: number; reasons: string[] | null }>('GET', '/billing/invoices/' + id + '/credit').then(d => { setCnData({ creditable: d.creditable, reasons: d.reasons }); setCnReason(d.reasons?.[0] ?? ''); }).catch(() => setCnData(null)); })}
        {!isDraft && btn('return_to_draft', 'إرجاع لمسودة', () => setReturnOpen(true))}
        {!isDraft && btn('review', 'تمت المراجعة', () => void act(() => api('POST', '/billing/invoices/' + id + '/review', {}), 'اتسجلت المراجعة.'))}
        {!isDraft && btn('preview', 'معاينة الصورة', () => setPreview(true))}
        <button type="button" className="link" onClick={onClose}>إغلاق</button>
      </div>}
    {/* قاعدة 5 ديسمبر: الفعل اللي الحساب مايقدرش يعمله يختفي مع سطر بيقول مين المسؤول (QA: المحاسب شاف زر تسجيل دفعة وضغطه فرجع 403). */}
    {!isDraft && data && !canRecord(me) && <RecordPaymentNote where="على الفاتورة دي"/>}
    {/* QA 5 ديسمبر: بعد «تأكيد وإصدار» الصفحة بتاخد ثواني لحد ما التحميل يخلص — هيكل تحميل بدل نص «جارٍ تحميل» أو «غير متاح». */}
    {isDraft && blocked('confirm_draft') && <p className="billing-notice" role="note">{blocked('confirm_draft')}</p>}
    {!data && !error && <div className="invoice-skeleton" role="status" aria-busy="true" aria-label="جارٍ تحميل الفاتورة"><span className="invoice-skeleton-bar w40" /><span className="invoice-skeleton-bar w70" /><span className="invoice-skeleton-bar w55" /><span className="invoice-skeleton-bar w90" /><span className="invoice-skeleton-bar w65" /></div>}
    {error && <><p role="alert" className="billing-notice">{error}</p><div className="screen-actions"><button type="button" className="link" onClick={onClose}>إغلاق</button></div></>}
    {data && doc && <div className="invoice-doc-layout">
      <div className="invoice-main-col">
      <h3>{isDraft ? 'مسودة' : <>فاتورة {ref0 ? <bdi dir="ltr">{ref0}</bdi> : noInvoiceReference}</>}</h3>
      <p>الأسرة: {family ?? 'مش متاح'}</p>
      <p className="invoice-badges">
        <span className="billing-status">{docBadge}</span>
        {settleBadge && <span className="billing-status">{settleBadge}</span>}
        {creditChip && <span className="billing-status">عليها إشعار دائن</span>}
        {!isDraft && data?.review && <span className="billing-status">تمت المراجعة</span>}
      </p>
      {!isDraft && data?.review && <p className="hint" role="status">اتراجعت في {formatInstant(data.review.reviewed_at)} — {data.review.reviewer_name ?? 'مستخدم غير معروف'}{data.review.note ? ' · ' + data.review.note : ''}</p>}
      {!isDraft && blocked('review') && actions.review?.visible && <p className="billing-notice" role="note">{blocked('review')}</p>}
      <dl className="invoice-meta">
        <div><dt>الفترة</dt><dd>{ltrIsolate(formatDate(doc.period_start, 'غير متاح'))} إلى {ltrIsolate(formatDate(doc.period_end, 'غير متاح'))}</dd></div>
        <div><dt>تاريخ الاستحقاق</dt><dd>{formatDate(doc.due_date, 'غير متاح')}</dd></div>
        <div><dt>تاريخ الفاتورة</dt><dd>{formatDate(invoiceDate, 'غير متاح')}</dd></div>
        <div><dt>تاريخ الترحيل</dt><dd>{postingDate ? formatDate(postingDate, 'غير متاح') : 'لسه ما اترحّلش'}</dd></div>
      </dl>
      {isDraft && <p className="hint">دي مسودة ولسه ما اتصدرتش.</p>}
      {!isDraft && data?.invoice?.status === 'void' && <p className="billing-notice">الفاتورة ملغاة.</p>}
      <div className="table-scroll invoice-lines-wrap"><table className="invoice-lines"><caption>البنود</caption><thead><tr><th>الطالب</th><th>الباقة</th><th>المبلغ</th><th>الخصم</th><th>الصافي</th></tr></thead>
        <tbody>{lines.length === 0 ? <tr><td colSpan={5}>مفيش بنود معروضة.</td></tr> : lines.map(l => <tr key={l.subscription_id}><td data-label="الطالب">{l.child_name ?? 'مش متاح'}</td><td data-label="الباقة">{l.package_key ? PACKAGE_LABELS[l.package_key as keyof typeof PACKAGE_LABELS] ?? 'مش متاح' : 'مش متاح'}</td><td data-label="المبلغ"><Money amount={l.amount} currency={currency} /></td><td data-label="الخصم">{l.discount_amount>0?<Money amount={l.discount_amount} currency={currency} />:null}</td><td data-label="الصافي"><Money amount={l.amount - l.discount_amount} currency={currency} /></td></tr>)}</tbody></table></div>
      <dl className="invoice-totals">
        <div><dt>الإجمالي قبل الخصم</dt><dd>{note(doc.subtotal, currency)}</dd></div>
        {doc.discount_total>0&&<div><dt>الخصم</dt><dd>{note(doc.discount_total, currency)}</dd></div>}
        <div><dt>إجمالي الفاتورة</dt><dd>{note(doc.total, currency)}</dd></div>
        {!isDraft && <>
          <div><dt>المسدّد بالدفعات</dt><dd>{note((data as IssuedDoc).paid_amount, currency)}</dd></div>
          <div><dt>مخصوم بإشعار دائن</dt><dd>{note((data as IssuedDoc).credit_note_reduction, currency)}</dd></div>
          <div><dt>الرصيد المطبّق</dt><dd>{note((data as IssuedDoc).credit_applied, currency)}</dd></div>
          <div><dt>المتبقي للتحصيل</dt><dd>{note((data as IssuedDoc).remaining, currency)}</dd></div>
        </>}
      </dl>
      {creditLots.length > 0 && <section className="invoice-credit-lots" aria-label="أرصدة متاحة">
        {/* طلب أحمد 4 Dec 2026: كل رصيد دائن للأسرة بسطر — المبلغ وتاريخه وجنبه «إضافة»؛ والقسم بيختفي خالص لو مفيش أرصدة. */}
        <h4>أرصدة متاحة</h4>
        <ul>{creditLots.map(l => {
          const a = actions.apply_credit, avail = l.available ?? 0;
          return <li key={l.id}>
            <span className="credit-lot-source">{l.reference ?? 'رصيد الأسرة'}</span>
            <Money amount={avail} currency={currency} />
            <time dateTime={l.created_at ?? undefined}>{formatInstant(l.created_at)}</time>
            {a?.visible && <button type="button" className="billing-secondary" disabled={!a.allowed || busy} title={a.allowed ? undefined : a.reason}
              onClick={() => { setCreditLot(l.id); setCreditAmount((avail / 100).toFixed(2)); setCreditOpen(true); }}>إضافة</button>}
          </li>;
        })}</ul>
      </section>}
      {!isDraft && data.balances && <section className="invoice-balances" aria-label="رصيد الأسرة">
        <h4>رصيد الأسرة</h4>
        {data.balances.balance === null || data.balances.available === null ? <p>الرصيد غير متاح حاليًا.</p> : <>
          <p>الرصيد: <Money amount={data.balances.balance} currency={currency} /> · المحجوز: {typeof data.balances.reserved === 'number' ? <Money amount={data.balances.reserved} currency={currency} /> : <UnavailableInline />} · المتاح بعد الحجز: <Money amount={data.balances.available} currency={currency} /> · أقصى مبلغ للتطبيق: {note(data.balances.max_apply, currency)}</p>
        </>}
        {/* DE-DISP-01 (QA 4 Dec 2026): لو فيه جزء محجوز، السطر ده بيقول السبب ببساطة قبل الزرار. */}
        {typeof data.balances.reserved === 'number' && data.balances.reserved > 0 && <p className="hint">الجزء المحجوز مربوط بطلب استرداد لسه مفتوح. بيتفك لوحده لما الطلب يتلغي أو يتقفل، وبعدها يبقى متاح للاستخدام.</p>}
        {btn('apply_credit', 'استخدم رصيد الأسرة', () => { setCreditLot(data.balances?.lots?.[0]?.id ?? ''); setCreditOpen(true); })}
        {blocked('apply_credit') && <p className="hint">{blocked('apply_credit')}</p>}
      </section>}
      <nav className="invoice-tabs" role="tablist">{(['payments', 'credit_notes', ...(actions.ledger?.visible ? ['ledger' as const] : [])] as const).map(t => <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'primary-action' : 'billing-secondary'} onClick={() => setTab(t)}>{t === 'payments' ? 'الدفعات' : t === 'credit_notes' ? 'الإشعارات الدائنة' : 'القيود'}</button>)}</nav>
      {tab === 'payments' && (!data.payments ? <p>{doc.status === 'draft' ? 'مفيش دفعات على المسودة.' : 'الدفعات غير متاحة لحسابك.'}</p> : data.payments.length === 0 ? <p>مفيش دفعات على الفاتورة.</p> : <div className="table-scroll"><table className="billing-table"><thead><tr><th>الرقم</th><th>التاريخ</th><th>إجمالي الدفعة</th><th>الحالة</th></tr></thead><tbody>{data.payments.map(p => <tr key={p.id}><td>{p.reference ? <bdi dir="ltr">{p.reference}</bdi> : <UnavailableInline />}</td><td>{formatInstant(p.paid_at, undefined, 'غير متاح')}</td><td><Money amount={p.amount} currency={p.currency} /></td><td>{p.reversed ? 'معكوسة' : 'غير معكوسة'}</td></tr>)}</tbody></table></div>)}
      {tab === 'credit_notes' && (!data.credit_notes ? <p>الإشعارات غير متاحة لحسابك.</p> : data.credit_notes.length === 0 ? <p>مفيش إشعارات دائنة.</p> : <div className="table-scroll"><table className="billing-table"><thead><tr><th>الرقم</th><th>المبلغ</th><th>الحالة</th><th>اتخصم من المستحق</th><th>اتضاف لرصيد الأسرة</th></tr></thead><tbody>{data.credit_notes.map(n => <tr key={n.id}><td>{n.reference ? <bdi dir="ltr">{n.reference}</bdi> : <UnavailableInline />}</td><td><Money amount={n.amount} currency={n.currency} /></td><td>{n.status === 'confirmed' ? 'مؤكد' : n.status === 'cancelled' || n.status === 'void' ? 'ملغاة' : <>مسودة {n.created_by !== `user:${me.user.id}` && <button type="button" className="link" disabled={busy} onClick={() => void act(() => api('POST', '/billing/credit-notes/' + n.id + '/confirm', {}), 'الإشعار اتأكد.')}>تأكيد الإشعار</button>} <button type="button" className="link" disabled={busy} onClick={() => void act(() => api('POST', '/billing/credit-notes/' + n.id + '/cancel', {}), 'مسودة الإشعار اتلغت.')}>إلغاء المسودة</button></>}</td><td><Money amount={n.debt_reduction} currency={n.currency} /></td><td><Money amount={n.credit_amount} currency={n.currency} /></td></tr>)}</tbody></table></div>)}
      {tab === 'ledger' && (actions.ledger?.visible ? (ledgerError ? <p>القيود ما اتحمّلتش. حدّث الصفحة.</p> : !ledger ? <p>جارٍ تحميل القيود…</p> : ledger.entries.length === 0 ? <p>مفيش قيود معروضة.</p> : <div className="table-scroll"><table className="billing-table"><thead><tr><th>التاريخ</th><th>النوع</th><th>المبلغ</th><th>الحسابات</th></tr></thead><tbody>{ledger.entries.map(e => <tr key={e.id}><td>{formatDate(e.posting_date, 'غير متاح')}</td><td>{e.source_type === 'invoice' ? 'فاتورة' : e.source_type === 'payment' ? 'دفعة' : e.source_type === 'credit_note' ? 'إشعار دائن' : 'قيد'}</td><td><Money amount={e.amount} currency={e.currency} /></td><td>{e.lines.map(l => `${(l.account_number ? l.account_number + ' ' : '') + (l.account_label ?? l.account_code ?? 'غير متاح')} ${(l.debit / 100).toFixed(2)}/${(l.credit / 100).toFixed(2)}`).join(' · ') || 'غير متاح'}</td></tr>)}</tbody></table></div>) : null)}
      {creditOpen && <form noValidate className="screen-actions" role="group" aria-label="استخدام رصيد الأسرة" onSubmit={e => { e.preventDefault(); const amt = parseMinor(creditAmount); const lot = (data.balances?.lots ?? []).find(l => l.id === creditLot); const max = Math.min(data.balances?.max_apply ?? 0, lot?.available ?? lot?.balance ?? 0); if (amt === null || amt <= 0 || amt > max) { setFlash('المبلغ لازم يكون أكبر من صفر وفي حدود المتاح.'); return; } void act(() => api('POST', '/billing/credit-applications', { origin_id: creditLot, invoice_id: id, amount: amt, currency, idempotency_key: crypto.randomUUID() }), 'الرصيد اتطبق على الفاتورة.').then(() => { setCreditOpen(false); setCreditAmount(''); }); }}>
        <label>المصدر<select value={creditLot} onChange={e => setCreditLot(e.target.value)}>{(data.balances?.lots ?? []).map(l => <option key={l.id} value={l.id}>{l.reference ?? 'رصيد الأسرة'}، متاح {((l.available ?? 0) / 100).toFixed(2)} {currency}</option>)}</select></label>
        <label>المبلغ<input inputMode="decimal" dir="ltr" value={creditAmount} onChange={e => setCreditAmount(e.target.value)} placeholder="0.00" /></label>
        <button type="submit" className="billing-secondary" disabled={busy}>تطبيق الرصيد</button>
        <button type="button" className="link" onClick={() => setCreditOpen(false)}>تراجع</button>
      </form>}
      {cnOpen && <form noValidate className="screen-actions" role="group" aria-label="إضافة إشعار دائن" onSubmit={e => { e.preventDefault(); const amt = parseMinor(cnAmount); if (!cnData || amt === null || amt <= 0 || amt > cnData.creditable || !cnReason) { setFlash('راجع المبلغ والسبب وحاول تاني.'); return; } void act(() => api('POST', '/billing/credit-notes', { invoice_id: id, amount: amt, currency, reason_code: cnReason, idempotency_key: crypto.randomUUID() }), 'مسودة الإشعار اتحفظت؛ لازم حد تاني يأكدها.').then(() => { setCnOpen(false); setCnAmount(''); }); }}>
        <label>المبلغ<input inputMode="decimal" dir="ltr" value={cnAmount} onChange={e => setCnAmount(e.target.value)} placeholder="0.00" /></label>
        <label>السبب<select value={cnReason} onChange={e => setCnReason(e.target.value)}>{(cnData?.reasons ?? []).map(r => <option key={r} value={r}>{r === 'correction' ? 'تصحيح' : r === 'duplicate' ? 'فاتورة مكررة' : r === 'service_cancelled' ? 'إلغاء الخدمة' : 'سبب تاني'}</option>)}</select></label>
        <button type="submit" className="billing-secondary" disabled={busy}>حفظ المسودة</button>
        <button type="button" className="link" onClick={() => setCnOpen(false)}>تراجع</button>
      </form>}
      {flash && <p role="status" className="billing-notice">{flash}</p>}
      {returnOpen && <div className="screen-actions" role="group" aria-label="إرجاع الفاتورة لمسودة"><label>سبب الإرجاع<input value={reason} onChange={e => setReason(e.target.value)} /></label><button type="button" className="billing-danger" disabled={reason.trim().length < 3 || busy} onClick={() => void act(async () => { const r = await returnToDraft(me, id, reason.trim()); if (onEditDraft) onEditDraft(doc!.family_id, r.draft_id); return r; }, 'الفاتورة رجعت لمسودة.').then(() => { setReturnOpen(false); setReason(''); })}>تأكيد الإرجاع لمسودة</button><button type="button" className="link" onClick={() => setReturnOpen(false)}>تراجع</button></div>}
      {preview && <OpenInvoice me={me} id={id} onClose={() => setPreview(false)} onEditDraft={onEditDraft} />}
      </div>
      <aside className="invoice-chatter-col">
        <Chatter me={me} entityType={isDraft ? 'invoice_draft' : 'invoice'} entityId={chatterId} extra={chatterExtra} />
      </aside>
    </div>}
  </section>;
}
