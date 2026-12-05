// Ahmed 29 Nov 2026: overdue invoices, payment reversal and refunds on one screen (owner/admin).
// The API re-checks every rule; this screen only collects exact facts and shows results.
import './billing.css';
import { useEffect, useRef, useState } from 'react';
import type { Currency } from '../../../contracts/types';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';
import { api, errorText, MAKER_CHECKER_REASON, REVERSAL_SELF_REASON, RequestError, type Me } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { useDirectory } from '../../../web/directory';
import { formatDate, invoicesText, overdueInvoicesText } from '../../../web/format';
import { parseMinor } from './money';
import { REFUND_CREDIT_BLOCK, REVERSAL_CREDIT_BLOCK } from '../credit-block';
import { Money, Result, Table, UnavailableInline, noInvoiceReference, statusLabels } from './parts';
import { canRecord, validId, validInvoiceReference, validPaymentReference } from './client';
import { loadOverdue, overdueSummary } from './overdue-client';

type PaymentFacts = { payment: { id: string; family_id: string; amount: number; currency: Currency; paid_at: string; kind: string; reversed: boolean; refunded: number }; allocations: { id: string; invoice_id: string; amount: number; invoice_reference?: string | null; invoice_status: string; invoice_balance: number; credit_blocked?: boolean | number }[] };
type CreditLot = { id: string; source_type: string; source_id: string; currency: Currency; original_amount: number; balance: number; invoice_id: string | null; reference?: string | null; payment_id?: string | null };
type Setup = { enabled: boolean; requesters: { id: string; name: string; role: string }[]; pending: { id: string; payment_id: string; amount: number; currency: Currency; reason_code: string; created_at: string; approved_by: string | null }[] };
const REVERSAL_REASONS = [['recording_error', 'غلط في التسجيل'], ['duplicate_payment', 'دفعة متسجلة مرتين'], ['reallocate', 'إعادة تخصيص على فواتير تانية'], ['correction', 'تصحيح'], ['other', 'سبب تاني']] as const;
const REFUND_REASONS = [['service_cancelled', 'إلغاء الخدمة'], ['duplicate_payment', 'دفعة متكررة'], ['other', 'سبب تاني']] as const;
// QA-I28: plain words for why a payment reversal is refused.
export const REVERSAL_CONFLICTS: Readonly<Record<string, string>> = {
  [REVERSAL_SELF_REASON]: 'مينفعش تعكس الدفعة دي بنفسك لأنك أنت اللي سجلتها. لازم مسؤول تاني عنده صلاحية العكس ينفذها.',
  'payment must reconcile before reversal': 'الدفعة دي ملهاش قيد مرحّل في دفتر الحسابات (غالبًا اتسجلت والمصدر مقفول). المالك يرحّل القيد الناقص من «الأرصدة والتحويلات»، وبعدها يعكسها.',
  'refunded payment cannot be reversed': 'الدفعة دي عليها مرتجع، فمينفعش تتعكس.',
  [REVERSAL_CREDIT_BLOCK]: 'مش هينفع نعكس الدفعة لأن الفاتورة عليها إشعار دائن مؤكد أو رصيد مطبّق. عكسها بيرجّع التخفيض ويسيب الرصيد، فالأسرة تاخد نفس المنفعة مرتين. المسار البديل: تسوية بالتصحيحات المحاسبية المعتمدة.',
  'original payment period locked or unavailable': 'شهر الدفعة الأصلي مقفول أو القيد الأصلي مش متاح. افتح الشهر الأول (المالك بس بيقدر يفتحه).',
};
// QA-I15: server names why a refund is blocked; show it in plain words instead of the generic conflict text.
export const REFUND_CONFLICTS: Readonly<Record<string, string>> = {
  // E-8: نفس النصوص مربوطة بسبب السيرفر الجديد، لأن النص الإنجليزي القديم مبقاش يوصل.
  refund_needs_credit_note: 'الفاتورة دي متأكدة في الحسابات، فالمرتجع عليها لازم يكون من رصيد إشعار دائن. اعمل إشعار دائن وأكّده من القسم اللي فوق، وبعدين اختار رصيده هنا.',
  refund_credit_unavailable: 'رصيد الإشعار الدائن مش كفاية أو مش متاح للمبلغ ده، أو مش على نفس الفاتورة اللي الدفعة متخصصة عليها.',
  'refund blocked: confirmed invoice needs a credit note first': 'الفاتورة دي متأكدة في الحسابات، فالمرتجع عليها لازم يكون من رصيد إشعار دائن. اعمل إشعار دائن وأكّده من القسم اللي فوق، وبعدين اختار رصيده هنا.',
  'refund credit unavailable': 'رصيد الإشعار الدائن مش كفاية أو مش متاح للمبلغ ده.',
  'refund credit does not match allocation': 'رصيد الإشعار الدائن ده مش على نفس الفاتورة اللي الدفعة متخصصة عليها.',
  'refund blocked: payment already reversed': 'الدفعة دي اتعكست قبل كده، فمينفعش يتعمل عليها مرتجع.',
  [REFUND_CREDIT_BLOCK]: 'مش هينفع نردّ فلوس عن دفعة على فاتورة عليها إشعار دائن مؤكد أو رصيد مطبّق. الردّ بيرجّع التخفيض ويسيب الرصيد، فالأسرة تاخد نفس المنفعة مرتين. المسار البديل: تسوية بالتصحيحات المحاسبية المعتمدة.',
  'refund blocked: payment not fully allocated': 'الدفعة دي مش متخصصة بالكامل على فواتير، والمرتجع محتاج تخصيص كامل.',
  'refund blocked: family has a legacy refund record': 'الأسرة دي عليها مرتجع قديم متسجل بالطريقة القديمة، فالمرتجع الجديد محتاج مراجعة من المهندس.',
  'refund approval was cancelled': 'الموافقة دي اتلغت. اعمل موافقة جديدة.',
  'refund approval already used': 'المرتجع ده اتسجل خلاص، فمينفعش تلغي الموافقة.',
  'refund payment unavailable or currency mismatch': 'الدفعة مش متاحة للمرتجع أو العملة مختلفة.',
};
const label = (list: readonly (readonly [string, string])[], k: string) => list.find(([v]) => v === k)?.[1] ?? 'سبب مش معروف';

export function Corrections({ me }: { me: Me }) {
  if (!canRecord(me)) return <p role="alert">الصفحة مش متاحة لحسابك.</p>;
  return <section className="billing-screen">
    <div className="screen-heading"><div><h2>المدينون المتأخرون</h2><p className="billing-intro">الفواتير المتأخرة، وعكس دفعة اتسجلت غلط، والإشعارات الدائنة، والمرتجعات. كل خطوة بتتسجل مين عملها وإمتى، ومفيش حاجة بتتحذف.</p></div></div>
    <OverdueSection me={me} />
    <ReversalSection me={me} />
    <CreditNoteSection me={me} />
    <RefundSection me={me} />
  </section>;
}

function OverdueSection({ me }: { me: Me }) {
  const [currency, setCurrency] = useState<Currency>('USD'), [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false);
  const { resource, reload } = useResource('overdue:' + me.user.id + ':' + currency, (s) => loadOverdue(me, currency, s));
  const families = resource.status === 'ready' ? resource.data.invoices.map((i) => i.family_id) : [];
  const dir = useDirectory(me, families, false);
  const mark = async () => {
    setBusy(true); setNotice(null);
    try { const r = await api<{ event_ids: string[] }>('POST', '/billing/overdue/emit', { currency }); setNotice({ ok: true, text: r.event_ids.length ? `اتسجلت ${overdueInvoicesText(r.event_ids.length)}، والمهام هتطلع للمسؤولين.` : 'كل المتأخرات متسجلة قبل كده.' }); reload(); }
    catch (e) { setNotice({ ok: false, text: errorText(e) }); } finally { setBusy(false); }
  };
  return <section className="billing-panel" aria-labelledby="overdue-h">
    <header className="billing-panel-heading"><div><h3 id="overdue-h">الفواتير المتأخرة</h3><p className="hint">فاتورة مفتوحة أو مدفوعة جزئيًا وعدى ميعادها والمهلة. المهلة من «إعدادات الحسابات».</p></div>
      <div className="screen-actions"><label>العملة<select value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}><option value="USD">USD</option><option value="EGP">EGP</option></select></label>
        <button type="button" disabled={busy || resource.status !== 'ready' || !resource.data.invoices.some((i) => !i.marked)} onClick={() => void mark()}>سجّل المتأخرات وطلّع مهام المتابعة</button></div></header>
    {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
    <Result resource={resource} reload={reload}>{(d) => d.invoices.length === 0 ? <p className="hint">مفيش فواتير متأخرة بالـ {d.currency} (المهلة {d.grace_days} يوم).</p> :
      <><OverdueTotal summary={overdueSummary(d)} /><Table label="الفواتير المتأخرة" className="overdue-table" mobileCards><thead><tr><th scope="col">الأسرة</th><th scope="col">الاستحقاق</th><th scope="col">الإجمالي</th><th scope="col">المسدد</th><th scope="col">المتبقي</th><th scope="col">الحالة</th><th scope="col">الفاتورة</th></tr></thead>
        <tbody>{d.invoices.map((i) => <tr key={i.id}><td data-label="الأسرة">{dir.family(i.family_id)?.parent_name ?? 'أسرة بدون اسم'}</td><td className="cell-date" data-label="الاستحقاق">{formatDate(i.due_date,'مش محدد')}</td><td data-label="الإجمالي"><Money amount={i.total} currency={i.currency} /></td><td data-label="المسدد"><Money amount={i.allocated} currency={i.currency} /></td><td data-label="المتبقي"><strong><Money amount={i.balance} currency={i.currency} /></strong></td><td className="cell-status" data-label="الحالة">{i.marked ? 'متعلّمة متأخرة' : 'لسه ما اتعلّمتش كمتأخرة'}</td><td data-label="الفاتورة"><bdi className="cell-id" dir="ltr" title={i.reference ?? undefined}>{'فاتورة '+(i.reference ?? noInvoiceReference)}</bdi></td></tr>)}</tbody></Table></>}</Result>
  </section>;
}

/** نفس الملخص اللي بيظهر في كارت «المتأخرات» في لوحة المالك (overdueSummary). */
export function OverdueTotal({ summary }: { summary: ReturnType<typeof overdueSummary> }) {
  return <p className="billing-notice" role="status" data-overdue-count={summary.count}>{overdueInvoicesText(summary.count)} · المتبقي عليها {summary.balance === null ? 'مش متاح' : <strong><Money amount={summary.balance} currency={summary.currency} /></strong>}{summary.truncated && <> · الجدول بيعرض أقدم الفواتير بس، والعدد والمبلغ فوق للكل</>}</p>;
}

const PAY_LOOKUP_REASON = 'اكتب رقم الدفعة، زي PAY/2026/00001. رقم الفاتورة (INV/...) مش بيتقبل هنا.';
const payOk = (id: string) => { const v = id.trim(); return validId(v) || validPaymentReference(v); };
function usePaymentLookup() {
  const [id, setId] = useState(''), [facts, setFacts] = useState<PaymentFacts | null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const load = async () => {
    setError(null); setFacts(null);
    const v = id.trim();
    if (!validId(v) && !validPaymentReference(v)) { setError(PAY_LOOKUP_REASON); return; }
    setBusy(true);
    // بند 9: رقم الدفعة المقروء PAY/YYYY/NNNNN فيه «/» فمينفعش يبقى جزء من المسار — بيتبعت كـ query على مسار مستقل.
    const path = validId(v) ? '/billing/payments/' + v + '/allocations' : '/billing/payment-allocations?reference=' + encodeURIComponent(v);
    try { setFacts(await api<PaymentFacts>('GET', path)); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return { id, setId, facts, setFacts, error, busy, load };
}
function PaymentLookup({ lookup }: { lookup: ReturnType<typeof usePaymentLookup> }) {
  const f = lookup.facts?.payment;
  return <><div className="billing-fields"><label>رقم الدفعة<input dir="ltr" value={lookup.id} onChange={(e) => { lookup.setId(e.target.value); lookup.setFacts(null); }} placeholder="PAY/2026/00001" /></label>
    <div className="billing-form-footer"><button type="button" className="billing-secondary" disabled={lookup.busy || !payOk(lookup.id)} onClick={() => void lookup.load()} {...reasonAttrs(payOk(lookup.id) ? null : PAY_LOOKUP_REASON, 'paylookup-reason')}>هات بيانات الدفعة</button></div></div>
    {!payOk(lookup.id) && <DisabledReason id="paylookup-reason">{PAY_LOOKUP_REASON}</DisabledReason>}
    {lookup.error && <p role="alert" className="billing-notice">{lookup.error}</p>}
    {f && <p className="hint">دفعة بمبلغ <Money amount={f.amount} currency={f.currency} /> بتاريخ {formatDate(f.paid_at.slice(0, 10))}، متخصصة على {invoicesText(lookup.facts!.allocations.length)}{f.reversed ? ' · الدفعة دي اتعكست قبل كده' : ''}{f.refunded ? <> · اترجع منها <Money amount={f.refunded} currency={f.currency} /></> : null}.</p>}
    {f && lookup.facts!.allocations.length > 0 && <ul className="hint">{lookup.facts!.allocations.map((a) => <li key={a.id}>فاتورة {a.invoice_reference ?? noInvoiceReference}: {statusLabels[a.invoice_status] ?? 'مش متاحة'} · المتبقي <Money amount={a.invoice_balance} currency={f.currency} /></li>)}</ul>}</>;
}

function ReversalSection({ me }: { me: Me }) {
  const lookup = usePaymentLookup(), [mode, setMode] = useState<'cash_correction' | 'to_credit'>('cash_correction'), [reason, setReason] = useState('recording_error'), [written, setWritten] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false), [sure, setSure] = useState(false);
  // The confirmation belongs to one payment and one choice: loading another payment or changing type/reason clears it.
  const confirmedFor = useRef<PaymentFacts | null>(null);
  if (confirmedFor.current !== lookup.facts) { confirmedFor.current = lookup.facts; if (sure) setSure(false); }
  // الزر بيتعطّل لو أي فاتورة عليها إشعار دائن مؤكد أو رصيد مطبّق — نفس حارس الخادم (قرار 4:56 ص).
  const creditBlocked = !!lookup.facts?.allocations.some((a) => !!a.credit_blocked);
  const p = lookup.facts?.payment, ready = !!p && !p.reversed && p.kind === 'payment' && !creditBlocked && sure && written.trim().length >= 8;
  // B8-07: أول شرط ناقص بس، بسبب واحد وخطوة واحدة، والمحال إليه اسم المسؤول.
  const owner = me.user.role === 'owner';
  const revReason = !p ? 'هات بيانات الدفعة الأول.'
    : p.reversed ? (owner ? 'الدفعة دي اتعكست قبل كده، ومينفعش تتعكس تاني من هنا.' : 'الدفعة دي اتعكست قبل كده. لو محتاج حاجة تانية كلّم المالك.')
    : p.kind !== 'payment' ? (owner ? 'دي مش دفعة عادية، فمينفعش تتعكس من هنا.' : 'دي مش دفعة عادية، فمينفعش تتعكس من هنا. كلّم المالك.')
    : creditBlocked ? (owner ? 'الدفعة دي محجوبة بسبب إشعار دائن مؤكد أو رصيد مطبّق، فمينفعش تتعكس.' : 'الدفعة دي محجوبة ومش ممكن تتعكس. كلّم المالك.')
    : !sure ? 'علّم على خانة التأكيد.'
    : written.trim().length < 8 ? 'اكتب سبب العكس، 8 حروف على الأقل.'
    : null;
  const submit = async () => {
    if (!p) return; setBusy(true); setNotice(null);
    try { await api('POST', '/billing/payment-reversals', { payment_id: p.id, currency: p.currency, mode, reason_code: reason, reversal_reason: written.trim(), idempotency_key: crypto.randomUUID() }, undefined, REVERSAL_CONFLICTS); setNotice({ ok: true, text: mode === 'to_credit' ? 'اتعكست الدفعة: المبلغ بقى رصيد للأسرة، مش مرتجع نقدي. راجع حالة كل فاتورة متأثرة تحت بعد التحديث.' : 'اتعكست الدفعة كتصحيح نقدي مسجل في الدفاتر. راجع حالة كل فاتورة متأثرة تحت بعد التحديث.' }); setSure(false); setWritten(''); await lookup.load(); }
    catch (e) { setNotice({ ok: false, text: errorText(e) }); } finally { setBusy(false); }
  };
  return <section className="billing-panel" aria-labelledby="reversal-h"><header className="billing-panel-heading"><div><h3 id="reversal-h">عكس دفعة</h3><p className="hint">لدفعة اتسجلت غلط أو مرتين. الدفعة الأصلية بتفضل في السجل، وبيتعمل قيد عكسي. الفلوس مبتتحركش من هنا.</p></div></header>
    <form noValidate className="billing-form" onSubmit={(e) => { e.preventDefault(); if (ready) void submit(); }}><fieldset><legend>بيانات العكس</legend>
      <PaymentLookup lookup={lookup} />
      <div className="billing-fields">
        <label>نوع العكس<select value={mode} onChange={(e) => { setMode(e.target.value as typeof mode); setSure(false); }}><option value="cash_correction">تصحيح: الدفعة متحسبش خالص</option><option value="to_credit">الفلوس تفضل رصيد للأسرة</option></select></label>
        <label>السبب<select value={reason} onChange={(e) => { setReason(e.target.value); setSure(false); }}>{REVERSAL_REASONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label>سبب العكس كتابةً<textarea value={written} onChange={(e) => { setWritten(e.target.value); setSure(false); }} minLength={8} required placeholder="اكتب سبب العكس بالتفصيل (8 أحرف على الأقل)" /></label>
      </div>
      <label><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} disabled={!p} /> متأكد إني عايز أعكس الدفعة دي ({label(REVERSAL_REASONS, reason)})</label>
      {creditBlocked && <p role="alert" className="billing-notice">{REVERSAL_CONFLICTS[REVERSAL_CREDIT_BLOCK]}</p>}
      {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
      {revReason && <DisabledReason id="reverse-reason">{revReason}</DisabledReason>}
      <div className="billing-form-footer"><button type="submit" className="billing-danger" disabled={busy || !ready} {...reasonAttrs(revReason, 'reverse-reason')}>اعكس الدفعة</button></div>
    </fieldset></form></section>;
}

// Ahmed 1 Dec 2026 (QA-I15 option A): a confirmed invoice is refunded only from a credit note's credit.
type NoteRow = { id: string; reference: string | null; amount: number; currency: Currency; reason_code: string; created_at: string; created_by: string; status: 'draft' | 'confirmed' | 'cancelled'; debt_reduction: number; credit_amount: number };
/** القيمة المعروضة لما الفاتورة ملهاش رقم مخزّن — ممنوع نعرض المعرّف الداخلي مكانه. */
const UNAVAILABLE_REF = 'مش متاح';
type InvoiceCredit = { invoice: { id: string; reference?: string | null; family_id: string; currency: Currency; total: number; status: string; settled: number; managed: boolean }; credited: number; creditable: number; notes: NoteRow[]; reasons: string[] | null };
const CREDIT_REASONS: Record<string, string> = { correction: 'تصحيح', service_cancelled: 'إلغاء الخدمة', other: 'سبب تاني' };
const NOTE_STATUS: Record<NoteRow['status'], string> = { draft: 'مسودة (مستني تأكيد)', confirmed: 'متأكد', cancelled: 'ملغي' };
export const MAKER_CHECKER_TEXT = 'اللي عمل المسودة مينفعش يأكدها بنفسه. لازم مالك أو أدمن تاني يأكدها.';
export const CREDIT_CONFLICTS: Readonly<Record<string, string>> = {
  [MAKER_CHECKER_REASON]: MAKER_CHECKER_TEXT,
  'confirmed invoice unavailable': 'الفاتورة دي مش متأكدة في الحسابات أو مش متاحة، فمينفعش عليها إشعار دائن.',
  'creditable balance exceeded': 'المبلغ أكبر من اللي فاضل يتعمل عليه إشعار دائن في الفاتورة دي.',
  'correction ledger source disabled': 'مصدر «الإشعار الدائن» مقفول في دفتر الحسابات. المالك يفتحه من «إعدادات الحسابات».',
  'payment must reconcile before credit': 'دفعة على الفاتورة دي لسه متطابقتش مع دفتر الحسابات، فمينفعش يطلع رصيد للأسرة قبل المطابقة.',
  'invoice already refunded': 'الفاتورة دي اترجع عليها مرتجع قديم، فمينفعش عليها إشعار دائن.',
  'credit note unavailable': 'الإشعار الدائن ده مش متاح أو حالته اتغيرت.',
  'credit note changed': 'الإشعار الدائن اتغير في نفس الوقت. حدّث وجرّب تاني.',
  'credit confirmation changed': 'التأكيد اتغير في نفس الوقت. حدّث وجرّب تاني.',
  'correction accounting period locked': 'الشهر المحاسبي ده مقفول.',
};
function CreditNoteSection({ me }: { me: Me }) {
  const [id, setId] = useState(''), [data, setData] = useState<InvoiceCredit | null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const [amountText, setAmount] = useState(''), [reason, setReason] = useState(''), [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const load = async (typed = id.trim()) => {
    setError(null);
    // 0140 (أحمد 12:48 ص + 1:06 ص): الخانة بتقبل رقم الفاتورة أو المعرّف الداخلي، لكن بعد الجلب بتعرض رقم الفاتورة بس،
    // والمعرّف الداخلي مبيظهرش ولا كمثال ولا كقيمة محفوظة؛ ولو الفاتورة بلا رقم مخزّن تظهر «غير متاح» مش المُدخل القديم.
    if (typed === UNAVAILABLE_REF && data) { setBusy(true); try { const d = await api<InvoiceCredit>('GET', '/billing/invoices/' + data.invoice.id + '/credit'); setData(d); setReason((r) => r && d.reasons?.includes(r) ? r : d.reasons?.[0] ?? ''); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } return; }
    if (!validId(typed) && !validInvoiceReference(typed)) { setData(null); setError('رقم الفاتورة مش صحيح. انسخه من «فواتير الأسر».'); return; }
    setBusy(true);
    try {
      let invoiceId = typed;
      if (!validId(typed)) {
        const found = await api<{ rows?: { id?: string }[] }>('GET', '/billing/invoices?limit=1&reference=' + encodeURIComponent(typed));
        const hit = Array.isArray(found?.rows) ? found.rows.find((r) => validId(r?.id)) : undefined;
        if (!hit) { setData(null); setError('مفيش فاتورة بالرقم ده. راجع الرقم من «فواتير الأسر».'); return; }
        invoiceId = hit.id!;
      }
      const d = await api<InvoiceCredit>('GET', '/billing/invoices/' + invoiceId + '/credit');
      setData(d); setId(d.invoice.reference ?? UNAVAILABLE_REF);
      setReason((r) => r && d.reasons?.includes(r) ? r : d.reasons?.[0] ?? '');
    } catch (e) { setData(null); setError(errorText(e)); } finally { setBusy(false); }
  };
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true); setNotice(null);
    try { await fn(); setNotice({ ok: true, text: ok }); await load(data!.invoice.id); } catch (e) { setNotice({ ok: false, text: errorText(e) }); } finally { setBusy(false); }
  };
  const i = data?.invoice, amount = parseMinor(amountText), canCreate = !!i && i.managed && !!reason && amount !== null && amount > 0 && amount <= (data?.creditable ?? 0);
  // B8: سبب واضح للزرار المعطّل، أول شرط ناقص بس.
  const createReason = !i ? 'هات بيانات الفاتورة الأول.'
    : !i.managed ? 'الفاتورة دي مش متأكدة في الحسابات، فالإشعار عليها بيتعمل من قسم المرتجعات.'
    : data!.reasons === null ? 'أسباب الإشعار الدائن في الإعدادات مش صالحة. المالك يصلحها الأول.'
    : !reason ? 'اختار سبب الإشعار.'
    : amount === null ? 'اكتب مبلغ صحيح، رقمين عشريين على الأكثر.'
    : amount <= 0 ? 'المبلغ لازم يكون أكبر من صفر.'
    : amount > (data?.creditable ?? 0) ? 'المبلغ أكبر من الفاضل على الفاتورة.'
    : null;
  const create = () => act(() => api('POST', '/billing/credit-notes', { invoice_id: i!.id, amount, currency: i!.currency, reason_code: reason, idempotency_key: crypto.randomUUID() }, undefined, CREDIT_CONFLICTS).then(() => setAmount('')), 'تمّ إنشاء مسودة الإشعار الدائن. لازم حد تاني من الإدارة أو المالك يأكّدها.');
  const confirm = (n: NoteRow) => act(() => api('POST', '/billing/credit-notes/' + n.id + '/confirm', {}, undefined, CREDIT_CONFLICTS), 'اتأكد الإشعار الدائن. لو الفاتورة كانت مدفوعة، المبلغ بقى رصيد للأسرة وتقدر تعمل منه مرتجع تحت.');
  const cancel = (n: NoteRow) => act(() => api('POST', '/billing/credit-notes/' + n.id + '/cancel', {}, undefined, CREDIT_CONFLICTS), 'اتلغت مسودة الإشعار الدائن.');
  return <section className="billing-panel" aria-labelledby="credit-h"><header className="billing-panel-heading"><div><h3 id="credit-h">إشعار دائن على فاتورة</h3><p className="hint">بيقلل مستحق فاتورة متأكدة. الجزء اللي مكانش لسه مدفوع بيتشال من الدين، والجزء المدفوع بيبقى رصيد للأسرة، ومنه بس يتعمل مرتجع فلوس. محتاج شخصين: واحد يعمل المسودة والتاني يأكّدها.</p></div></header>
    <form noValidate className="billing-form" onSubmit={(e) => { e.preventDefault(); if (canCreate) void create(); }}><fieldset><legend>الفاتورة</legend>
      <div className="billing-fields"><label>رقم الفاتورة<input dir="ltr" value={id} onChange={(e) => { setId(e.target.value); setData(null); setNotice(null); }} placeholder="INV/2026/00161" /></label>
        <div className="billing-form-footer"><button type="button" className="billing-secondary" disabled={busy || !id.trim()} onClick={() => void load()} {...reasonAttrs(id.trim() ? null : 'اكتب رقم الفاتورة.', 'invoice-lookup-reason')}>هات بيانات الفاتورة</button></div></div>
      {!id.trim() && <DisabledReason id="invoice-lookup-reason">اكتب رقم الفاتورة.</DisabledReason>}
      {error && <p role="alert" className="billing-notice">{error}</p>}
      {i && <p className="hint">فاتورة بإجمالي <Money amount={i.total} currency={i.currency} />، المسدد منها <Money amount={i.settled} currency={i.currency} />، عليها إشعارات دائنة متأكدة بـ <Money amount={data!.credited} currency={i.currency} />، وفاضل يتعمل عليها لحد <Money amount={data!.creditable} currency={i.currency} />.{i.managed ? '' : ' الفاتورة دي مش متأكدة في الحسابات (فاتورة قديمة)، فالمرتجع عليها بيتعمل مباشرة من قسم المرتجعات.'}</p>}
      {data && data.notes.length > 0 && <Table label="الإشعارات الدائنة على الفاتورة"><thead><tr><th scope="col">الرقم</th><th scope="col">المبلغ</th><th scope="col">السبب</th><th scope="col">الحالة</th><th scope="col">اتشال من الدين</th><th scope="col">بقى رصيد</th><th scope="col">إجراء</th></tr></thead>
        <tbody>{data.notes.map((n) => { const mine = n.created_by === 'user:' + me.user.id; return <tr key={n.id}><td>{n.reference ? <bdi dir="ltr">{n.reference}</bdi> : n.status === 'confirmed' ? <UnavailableInline /> : 'لسه ما اتصدرش'}</td><td><Money amount={n.amount} currency={n.currency} /></td><td>{CREDIT_REASONS[n.reason_code] ?? n.reason_code}</td><td>{NOTE_STATUS[n.status]}</td><td>{n.status === 'confirmed' ? <Money amount={n.debt_reduction} currency={n.currency} /> : 'لسه ما اتأكدش'}</td><td>{n.status === 'confirmed' ? <Money amount={n.credit_amount} currency={n.currency} /> : 'لسه ما اتأكدش'}</td>
          <td>{n.status === 'draft' ? <><button type="button" disabled={busy || mine} title={mine ? 'اللي عمل المسودة ميأكدهاش' : undefined} onClick={() => void confirm(n)}>أكّد</button> <button type="button" className="billing-secondary" disabled={busy} onClick={() => void cancel(n)}>الغي</button>{mine && <span className="hint"> لازم حد تاني يأكّدها</span>}</> : ''}</td></tr>; })}</tbody></Table>}
      {i?.managed && <><div className="billing-fields">
        <label>مبلغ الإشعار ({i.currency})<input dir="ltr" inputMode="decimal" value={amountText} onChange={(e) => setAmount(e.target.value)} aria-invalid={amountText !== '' && !canCreate} /></label>
        <label>السبب<select value={reason} onChange={(e) => setReason(e.target.value)}>{(data!.reasons ?? []).map((r) => <option key={r} value={r}>{CREDIT_REASONS[r] ?? r}</option>)}</select></label>
      </div>
      {data!.reasons === null && <p role="alert" className="billing-notice">أسباب الإشعار الدائن في الإعدادات مش صالحة. المالك يصلحها الأول.</p>}
      {createReason && <DisabledReason id="credit-create-reason">{createReason}</DisabledReason>}
      <div className="billing-form-footer"><button type="submit" disabled={busy || !canCreate} {...reasonAttrs(createReason, 'credit-create-reason')}>اعمل مسودة إشعار دائن</button></div></>}
            {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
    </fieldset></form></section>;
}

function RefundSection({ me }: { me: Me }) {
  const { resource, reload } = useResource('refund-setup:' + me.user.id, (s) => api<Setup>('GET', '/billing/refund-setup', undefined, s));
  return <section className="billing-panel" aria-labelledby="refund-h"><header className="billing-panel-heading"><div><h3 id="refund-h">المرتجعات</h3><p className="hint">المرتجع محتاج شخصين: واحد من الإدارة أو المالك يوافق، والتاني يسجّله بعد ما الفلوس ترجع فعلًا للأسرة بالكود اللي بيطلع من الموافقة.</p></div></header>
    <Result resource={resource} reload={reload}>{(d) => !d.enabled ? <p className="hint">المرتجعات مقفولة حاليًا من الإعدادات.</p> : <>
      <RefundApprove setup={d} />
      <RefundRecord setup={d} onDone={reload} />
    </>}</Result></section>;
}
// دوت round70 (ثانيًا، رِلي 5:31:15 م): المفتاح ما يتولّدش عند الفتح/التحديث — زر «موافقة جديدة» هو اللي بيولّده صراحة. قفل إرسال متزامن جوه المعالج، وعند النتيجة غير المؤكدة المفتاح والبيانات بيفضلوا كما هما فإعادة المحاولة بنفس المفتاح آمنة.
export function useRefundApproval() {
  const [key, setKey] = useState<string | null>(null), [busy, setBusy] = useState(false), [done, setDone] = useState<string | null>(null);
  const inflight = useRef(false);
  const begin = () => { if (inflight.current) return null; const k = crypto.randomUUID(); setKey(k); setDone(null); return k; };
  const submit = async (call: (key: string) => Promise<void>): Promise<'ok' | 'error' | 'locked'> => {
    if (inflight.current || !key || done) return 'locked';
    inflight.current = true; setBusy(true);
    try { await call(key); setDone(key); return 'ok'; }
    catch { return 'error'; }
    finally { inflight.current = false; setBusy(false); }
  };
  return { key, busy, done, begin, submit };
}
function RefundApprove({ setup }: { setup: Setup }) {
  const lookup = usePaymentLookup(), [amountText, setAmount] = useState(''), [reason, setReason] = useState('service_cancelled'), [who, setWho] = useState('');
  const approval = useRefundApproval(), key = approval.key, code = approval.done, busy = approval.busy;
  const [error, setError] = useState<string | null>(null);
  // Credit lots (from confirmed credit notes) on this payment's invoices: a confirmed invoice is refunded only from one of them.
  const [lots, setLots] = useState<CreditLot[] | null>(null), [lotId, setLotId] = useState('');
  useEffect(() => {
    setLots(null); setLotId(''); const f = lookup.facts; if (!f) return; const c = new AbortController();
    api<{ lots: CreditLot[] }>('GET', '/billing/families/' + f.payment.family_id + '/credit?currency=' + f.payment.currency, undefined, c.signal)
      .then((r) => { if (!c.signal.aborted) setLots(r.lots.filter((l) => l.balance > 0 && (f.payment.reversed ? l.payment_id === f.payment.id && f.allocations.length === 1 : l.invoice_id !== null && f.allocations.some((a) => a.invoice_id === l.invoice_id)))); }).catch(() => { if (!c.signal.aborted) setLots([]); });
    return () => c.abort();
  }, [lookup.facts]);
  const lot = lots?.find((l) => l.id === lotId) ?? null, lotAllocation = lot ? (lot.payment_id ? lookup.facts?.allocations[0] ?? null : lookup.facts?.allocations.find((a) => a.invoice_id === lot.invoice_id) ?? null) : null;
  const p = lookup.facts?.payment, amount = parseMinor(amountText), left = p ? Math.min(p.amount - p.refunded, lot ? Math.min(lot.balance, lotAllocation?.amount ?? 0) : Infinity) : 0;
  const valid = !!p && (!p.reversed || (!!lot && lot.payment_id === p.id)) && amount !== null && amount > 0 && amount <= left && !!who && (!lot || !!lotAllocation);
  const split = () => { if (lot) return lotAllocation && amount !== null && amount <= lotAllocation.amount ? [{ allocation_id: lotAllocation.id, amount }] : null; let rest = amount ?? 0; const out: { allocation_id: string; amount: number }[] = []; for (const a of lookup.facts?.allocations ?? []) { if (rest <= 0) break; const n = Math.min(rest, a.amount); out.push({ allocation_id: a.id, amount: n }); rest -= n; } return rest === 0 ? out : null; };
  const submit = async () => {
    const allocations = split(); if (!p || !allocations || amount === null) { setError('المبلغ أكبر من المتخصص على الفواتير.'); return; }
    setError(null);
    let failed: unknown = null;
    const out = await approval.submit(async (k) => { try { await api('POST', '/billing/refund-approvals', { payment_id: p.id, amount, currency: p.currency, reason_code: reason, allocations, idempotency_key: k, requester_user_id: who, ...(lot ? { credit_lot_id: lot.id } : {}) }, undefined, REFUND_CONFLICTS); } catch (e) { failed = e; throw e; } });
    if (out === 'error') setError(failed instanceof RequestError ? 'الاتصال اتقطع قبل ما نتأكد إن الموافقة اتسجلت. البيانات والمفتاح محفوظين زي ما هما: حاول تاني بنفس البيانات، ولو متأكد إنها ما اتسجلتش اضغط «موافقة جديدة».' : errorText(failed));
  };
  const fresh = () => { setAmount(''); setWho(''); setLotId(''); setError(null); approval.begin(); };
  if (!setup.requesters.length) return <p className="hint">محتاج حساب إدارة أو مالك تاني نشط عشان يسجّل المرتجع.</p>;
  return <form noValidate className="billing-form" onSubmit={(e) => { e.preventDefault(); if (valid) void submit(); }}><fieldset><legend>1. موافقة على مرتجع</legend>
    <PaymentLookup lookup={lookup} />
    <div className="billing-fields">
      <label>من رصيد الأسرة (إشعار دائن أو فاتورة ملغاة)<select value={lotId} onChange={(e) => setLotId(e.target.value)} disabled={!lots}><option value="">من غير رصيد (فاتورة قديمة مش متأكدة)</option>{(lots ?? []).map((l) => <option key={l.id} value={l.id}>رصيد {(l.balance / 100).toFixed(2)} {l.currency} {l.invoice_id ? ' · فاتورة ' + (l.reference ?? noInvoiceReference) : ' · من إلغاء فاتورة (رصيد الأسرة)'}</option>)}</select></label>
      <label>المبلغ{p ? ` (${p.currency})` : ''}<input dir="ltr" inputMode="decimal" value={amountText} onChange={(e) => setAmount(e.target.value)} aria-invalid={amountText !== '' && (amount === null || amount > left)} /></label>
      <label>السبب<select value={reason} onChange={(e) => setReason(e.target.value)}>{REFUND_REASONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label>اللي هيسجّل المرتجع<select value={who} onChange={(e) => setWho(e.target.value)}><option value="">اختار</option>{setup.requesters.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
    </div>
    {error && <p role="alert" className="billing-notice">{error}</p>}
    {code && <p role="status" className="billing-notice">اتوافق على المرتجع. ابعت الكود ده للي هيسجّله: <bdi dir="ltr" className="cell-id">{code}</bdi></p>}
    <div className="billing-form-footer">{!key || code
      ? <button type="button" disabled={busy} onClick={fresh}>إعادة ضبط الموافقة</button>
      : <button type="submit" disabled={busy || !valid}>وافق على المرتجع</button>}</div>
  </fieldset></form>;
}
function RefundRecord({ setup, onDone }: { setup: Setup; onDone: () => void }) {
  const [pick, setPick] = useState(''), [code, setCode] = useState(''), [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setNotice(null);
    try { await api('POST', '/billing/refunds', { approval_id: pick, idempotency_key: code.trim() }); setNotice({ ok: true, text: 'اتسجل المرتجع.' }); setPick(''); setCode(''); onDone(); }
    catch (e) { setNotice({ ok: false, text: errorText(e) }); } finally { setBusy(false); }
  };
  // M28: an approval that names the wrong recorder can be cancelled (with a reason) instead of staying stuck.
  const cancel = async () => {
    const reason = window.prompt('سبب إلغاء الموافقة (3 حروف على الأقل)')?.trim(); if (!pick || !reason) return;
    setBusy(true); setNotice(null);
    try { await api('POST', `/billing/refund-approvals/${pick}/cancel`, { reason }); setNotice({ ok: true, text: 'اتلغت الموافقة. اعمل موافقة جديدة وحدد الشخص الصح.' }); setPick(''); setCode(''); onDone(); }
    catch (e) { setNotice({ ok: false, text: errorText(e) }); } finally { setBusy(false); }
  };
  return <form noValidate className="billing-form" onSubmit={(e) => { e.preventDefault(); if (pick && code.trim()) void submit(); }}><fieldset><legend>2. تسجيل مرتجع اتوافق عليه</legend>
    {setup.pending.length === 0 ? <p className="hint">مفيش مرتجعات مستنياك.</p> : <>
      <div className="billing-fields"><label>المرتجع<select value={pick} onChange={(e) => setPick(e.target.value)}><option value="">اختار</option>{setup.pending.map((a) => <option key={a.id} value={a.id}>{(a.amount / 100).toFixed(2)} {a.currency} · {label(REFUND_REASONS, a.reason_code)}{a.approved_by ? ' · وافق ' + a.approved_by : ''}</option>)}</select></label>
        <label>كود الموافقة<input dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} /></label></div>
      {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
      <div className="billing-form-footer"><button type="submit" disabled={busy || !pick || !code.trim()}>سجّل المرتجع</button><button type="button" className="secondary" disabled={busy || !pick} onClick={() => void cancel()}>إلغاء الموافقة دي</button></div></>}
  </fieldset></form>;
}
