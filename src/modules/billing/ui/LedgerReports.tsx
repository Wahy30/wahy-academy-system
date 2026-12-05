import './billing.css';
import { useState } from 'react';
import { api, errorText, type Me } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { Money, Pager, Result, Table } from './parts';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';
import { canChangePeriodLock, canReadLedgerReports, changeLock, loadChecklist, loadJournal, loadReport, type Checklist, type Cur, type ReportKind, type ReportRow } from './ledger-reports-client';

export const REPORT_LABELS: Record<ReportKind, string> = { trial_balance: 'ميزان المراجعة', income_statement: 'الأرباح والخسائر', cash_movements: 'حركة النقدية', balances: 'الأرصدة' };
const SOURCES: Record<string, string> = { invoice: 'فواتير', payment: 'دفعات', refund: 'مرتجعات', credit_note: 'إشعارات دائنة', credit_application: 'استخدام رصيد', payment_reversal: 'عكس دفعة', expense: 'مصروفات', expense_payment: 'سداد مصروفات', payroll_accrual: 'استحقاق مدرسين', payroll_payment: 'صرف مرتبات', ad_spend: 'صرف إعلاني' };
const srcName = (s: string) => SOURCES[s] ?? 'مصدر آخر';
// الأسماء من الداتا بس (ledger_accounts.label)؛ مش موجود = «غير متاح»، وممنوع الكود يظهر كبديل.
const acctName = (acct: Record<string, string>, code: string) => acct[code] ?? 'مش متاح';
// بند ٥: عمود رقم في ميزان المراجعة والأرباح والخسائر بس.
const NUM_COL: Record<string, boolean> = { trial_balance: true, income_statement: true, cash_movements: true, balances: true };
// الرقم والاسم من صف التقرير نفسه (مسار التقارير المحمي) — مش من كتالوج الحسابات المخصص للمالك.
// الاسم مرة واحدة: لو اسم الفئة نفس اسم الحساب منعرضهوش مرتين (قرار أحمد، بند ٤).
const name = (r: ReportRow) => {
  if (r.source_type && !r.account_code) return srcName(r.source_type);
  const account = r.account_label && r.account_label.trim() ? r.account_label : r.account_code ? 'مش متاح' : '';
  const category = r.category_label ?? '';
  const shown = category && category !== account ? account + ' / ' + category : account;
  return shown + (r.source_type ? ' (' + srcName(r.source_type) + ')' : '');
};
const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => today().slice(0, 8) + '01';
const prevMonth = () => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); };

export function LedgerReports({ me }: { me: Me }) {
  if (!canReadLedgerReports(me)) return <p role="alert">الصفحة مش متاحة لحسابك.</p>;
  return <section className="billing-screen">
    <div className="screen-heading"><div><h2>تقارير الحسابات وإقفال الشهر</h2><p className="billing-intro">كل الأرقام من دفتر الحسابات المرحَّل بس. الدولار والجنيه منفصلين ومبيجمعوش مع بعض. الإيراد في الأرباح والخسائر بتاريخ إصدار الفاتورة، مش بتاريخ الدفع.</p></div></div>
    <Reports me={me} />
    <PeriodClose me={me} />
  </section>;
}

function Reports({ me }: { me: Me }) {
  const [kind, setKind] = useState<ReportKind>('trial_balance'), [currency, setCurrency] = useState<Cur>('USD'), [start, setStart] = useState(monthStart()), [end, setEnd] = useState(today());
  const [cursors, setCursors] = useState<string[]>([]), [open, setOpen] = useState<string | null>(null), [journal, setJournal] = useState<string | null>(null);
  const after = cursors.length ? cursors[cursors.length - 1]! : null, valid = /^\d{4}-\d{2}-\d{2}$/.test(end) && (kind === 'balances' || /^\d{4}-\d{2}-\d{2}$/.test(start) && start <= end);
  const { resource, reload } = useResource(valid ? ['ledger-report', me.user.id, kind, currency, kind === 'balances' ? '' : start, end, after ?? ''].join(':') : null, (s) => loadReport(me, { kind, currency, start: kind === 'balances' ? null : start, end, after }, s));
  // QA 4 Dec 2026 (جولة تانية): كتالوج الحسابات ده للمالك بس — الأدمن بياخد 403 «ledger administration required»،
  // وكان التحذير بيظهر كأن الأسماء فشلت وهي أصلاً جاية من صفوف التقرير نفسها. فمش بنطلبه غير للمالك،
  // والتحذير بقى للحالات اللي بيفشل فيها الطلب فعلاً (5xx/شبكة).
  const canLoadCatalog = me.user.role === 'owner';
  const accts = useResource(canLoadCatalog ? 'ledger-account-names' : null, (s) => api<{ accounts: { code: string; label: string; number?: string | null }[] }>('GET', '/billing/ledger/accounts', undefined, s).then((d) => (d && Array.isArray(d.accounts) ? d.accounts : [])));
  // عمود «البند» اسم بس، والرقم في عموده (ملاحظة الـQA).
  const acctNames: Record<string, string> = {};
  const acctNums: Record<string, string> = {};
  if (accts.resource.status === 'ready') for (const a of accts.resource.data) { acctNames[a.code] = a.label; acctNums[a.code] = a.number ?? ''; }
  const reset = () => { setCursors([]); setOpen(null); setJournal(null); };
  return <section className="billing-panel" aria-label="التقارير">
    <h3>التقارير</h3>
    <div className="billing-fields">
      <label>التقرير<select value={kind} onChange={(e) => { setKind(e.target.value as ReportKind); reset(); }}>{(Object.keys(REPORT_LABELS) as ReportKind[]).map((k) => <option key={k} value={k}>{REPORT_LABELS[k]}</option>)}</select></label>
      <label>العملة<select value={currency} onChange={(e) => { setCurrency(e.target.value as Cur); reset(); }}><option value="USD">دولار (USD)</option><option value="EGP">جنيه (EGP)</option></select></label>
      {kind !== 'balances' && <label>من<input type="date" dir="ltr" value={start} onChange={(e) => { setStart(e.target.value); reset(); }} /></label>}
      <label>{kind === 'balances' ? 'الرصيد لحد' : 'إلى'}<input type="date" dir="ltr" value={end} onChange={(e) => { setEnd(e.target.value); reset(); }} /></label>
    </div>
    {!valid && <p role="alert" className="billing-notice">اختار تواريخ صحيحة (البداية قبل النهاية).</p>}
    {accts.resource.status === 'error' && <p role="alert" className="billing-notice" data-account-names-error>تعذّر تحميل أسماء الحسابات، فبعض البنود هتظهر بالكود أو من غير اسم. <button type="button" className="link" onClick={accts.reload}>إعادة المحاولة</button></p>}
    {valid && <Result resource={resource} reload={reload}>{(r) => <>
      <p className="hint">{r.row_count.toLocaleString('en-US')} حسابًا محاسبيًا · {r.line_count.toLocaleString('en-US')} سطر قيد. {kind === 'balances' ? 'الرصيد تراكمي لحد التاريخ ده.' : ''}</p>
      {r.rows.length === 0 ? <p className="billing-notice" role="status">مفيش حركة مرحَّلة في الفترة دي.</p> : <Table label={REPORT_LABELS[kind]}>
        <thead><tr>{NUM_COL[kind] && <th scope="col">الرقم</th>}<th scope="col">البند</th>{kind === 'trial_balance' && <><th scope="col">مدين</th><th scope="col">دائن</th></>}{kind === 'income_statement' && <><th scope="col">إيراد</th><th scope="col">مصروف</th></>}{kind === 'cash_movements' && <><th scope="col">داخل</th><th scope="col">خارج</th><th scope="col">الصافي</th></>}{kind === 'balances' && <th scope="col">الرصيد</th>}<th scope="col">الأسطر</th></tr></thead>
        <tbody>{r.rows.map((x) => <RowView key={x.key} kind={kind} cur={currency} row={x} open={open === x.key} onToggle={() => setOpen(open === x.key ? null : x.key)} onJournal={setJournal} acct={acctNames} />)}</tbody>
        {kind !== 'balances' && <tfoot><tr>{NUM_COL[kind] && <td />}<th scope="row">الإجمالي</th>{kind === 'trial_balance' && <><td><Money amount={r.total.debit} currency={currency} /></td><td><Money amount={r.total.credit} currency={currency} /></td></>}{kind === 'income_statement' && <><td><Money amount={r.total.revenue} currency={currency} /></td><td><Money amount={r.total.expense} currency={currency} /></td></>}{kind === 'cash_movements' && <><td><Money amount={r.total.cash_in} currency={currency} /></td><td><Money amount={r.total.cash_out} currency={currency} /></td><td><Money amount={r.total.cash_net} currency={currency} /></td></>}<td /></tr>
          {kind === 'income_statement' && <tr>{NUM_COL[kind] && <td />}<th scope="row">صافي الدخل</th><td colSpan={NUM_COL[kind] ? 2 : 3}><Money amount={r.total.net_income} currency={currency} /></td></tr>}</tfoot>}
        {kind === 'balances' && <tfoot><tr><td colSpan={4} className="hint">مفيش إجمالي في الأرصدة: الحسابات أنواع مختلفة (أصول والتزامات) ومش بيتجمعوا في رقم واحد.</td></tr></tfoot>}
      </Table>}
      <Pager count={cursors.length} next={r.next_cursor} onBack={() => { setCursors(cursors.slice(0, -1)); setOpen(null); }} onNext={(c) => { setCursors([...cursors, c]); setOpen(null); }}/>
    </>}</Result>}
    {journal && <JournalView me={me} id={journal} onClose={() => setJournal(null)} acct={acctNames} />}
  </section>;
}
function RowView({ kind, cur, row, open, onToggle, onJournal, acct }: { kind: ReportKind; cur: Cur; row: ReportRow; open: boolean; onToggle: () => void; onJournal: (id: string) => void; acct: Record<string, string> }) {
  return <><tr>
    {NUM_COL[kind] && <td dir="ltr">{row.account_number ?? 'مش متاح'}</td>}<th scope="row">{name(row)}</th>
    {kind === 'trial_balance' && <><td><Money amount={row.debit} currency={cur} /></td><td><Money amount={row.credit} currency={cur} /></td></>}
    {kind === 'income_statement' && <><td><Money amount={row.revenue} currency={cur} /></td><td><Money amount={row.expense} currency={cur} /></td></>}
    {kind === 'cash_movements' && <><td><Money amount={row.cash_in} currency={cur} /></td><td><Money amount={row.cash_out} currency={cur} /></td><td><Money amount={row.cash_net} currency={cur} /></td></>}
    {kind === 'balances' && <td><Money amount={row.normal_balance} currency={cur} /></td>}
    <td><button type="button" className="billing-secondary" aria-expanded={open} onClick={onToggle}>{row.line_count.toLocaleString('en-US')}</button></td>
  </tr>{open && <tr><td colSpan={NUM_COL[kind] ? 7 : 6}><ul className="billing-settings">
    {row.lines.map((l) => <li key={l.line_id}><bdi dir="ltr">{l.posting_date}</bdi> {srcName(l.source_type)} {l.debit > 0 ? <>مدين <Money amount={l.debit} currency={cur} /></> : <>دائن <Money amount={l.credit} currency={cur} /></>} <button type="button" className="billing-secondary" onClick={() => onJournal(l.journal_id)}>عرض القيد</button></li>)}
    {row.lines_truncated && <li className="hint">معروض أول {row.lines.length} سطر بس. الأرقام فوق شاملة كل الأسطر؛ ضيّق الفترة عشان تشوف الباقي.</li>}
  </ul></td></tr>}</>;
}
function JournalView({ me, id, onClose, acct }: { me: Me; id: string; onClose: () => void; acct: Record<string, string> }) {
  const { resource, reload } = useResource('ledger-journal:' + me.user.id + ':' + id, (s) => loadJournal(me, id, s));
  return <section className="billing-detail" aria-label="قيد اليومية"><h3>قيد اليومية</h3>
    <Result resource={resource} reload={reload}>{(d) => <>
      <p className="hint">{srcName(d.journal.source_type)} · <bdi dir="ltr">{d.journal.posting_date}</bdi> · {d.journal.posting_kind === 'reverse' ? 'قيد عكسي' : d.journal.posting_kind === 'post' ? 'قيد عادي' : 'نوع قيد آخر'}</p>
      <Table label="أسطر القيد"><thead><tr><th scope="col">الحساب</th><th scope="col">مدين</th><th scope="col">دائن</th></tr></thead>
        <tbody>{d.lines.map((l) => <tr key={l.line_id}><th scope="row">{acctName(acct, l.account_code)}</th><td>{l.debit > 0 ? <Money amount={l.debit} currency={d.journal.currency} /> : ''}</td><td>{l.credit > 0 ? <Money amount={l.credit} currency={d.journal.currency} /> : ''}</td></tr>)}</tbody>
        <tfoot><tr><th scope="row">الإجمالي</th><td><Money amount={d.total.debit} currency={d.journal.currency} /></td><td><Money amount={d.total.credit} currency={d.journal.currency} /></td></tr></tfoot></Table>
    </>}</Result>
    <button type="button" className="billing-secondary" onClick={onClose}>إغلاق</button>
  </section>;
}
/** B8-10: أول شرط ناقص بس، بسبب واحد وخطوة واحدة. */
export const closeReason = (c: Checklist, owner = false): string | null => c.can_close ? null
  : c.draft_journal_count > 0 ? 'فيه قيود مسودة. اعتمدها أو احذفها قبل الإقفال.'
  : c.issue_count > 0 ? (owner ? 'فيه فروق في الحسابات. راجع تقرير الفروق وصلّح الفرق قبل الإقفال.' : 'فيه فروق في الحسابات. راجع تقرير الفروق قبل الإقفال، ولو الفرق مش واضح كلّم المالك.')
  : (owner ? 'الشهر مش جاهز للإقفال. راجع تقرير الفروق قبل الإقفال.' : 'الشهر مش جاهز للإقفال. راجع تقرير الفروق قبل الإقفال، ولو مش واضح كلّم المالك.');

function PeriodClose({ me }: { me: Me }) {
  const [period, setPeriod] = useState(prevMonth()), [reason, setReason] = useState(''), [confirm, setConfirm] = useState<'close' | 'reopen' | null>(null), [busy, setBusy] = useState(false), [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const ok = /^\d{4}-(0[1-9]|1[0-2])$/.test(period), owner = canChangePeriodLock(me);
  const { resource, reload } = useResource(ok ? 'ledger-period:' + me.user.id + ':' + period : null, (s) => loadChecklist(me, period, s));
  async function apply(c: Checklist, action: 'close' | 'reopen') {
    setBusy(true); setNotice(null);
    try { await changeLock(me, c, action, reason.trim()); setNotice({ ok: true, text: action === 'close' ? 'الشهر اتقفل.' : 'الشهر اتفتح.' }); setReason(''); }
    catch (e) { setNotice({ ok: false, text: errorText(e) }); }
    finally { setConfirm(null); setBusy(false); reload(); }
  }
  return <section className="billing-panel" aria-label="إقفال الشهر">
    <h3>إقفال الشهر</h3>
    <p className="hint">القفل بيمنع أي ترحيل بتاريخ جوه الشهر. الإقفال بيترفض لو فيه قيود مسودة أو فروق بين المستندات والدفتر. فتح شهر مقفول للمالك بس وبسبب بيتسجل.</p>
    <div className="billing-fields"><label>الشهر<input dir="ltr" placeholder="2026-11" value={period} onChange={(e) => { setPeriod(e.target.value); setConfirm(null); setNotice(null); }} /></label></div>
    {!ok && <p role="alert" className="billing-notice">اكتب الشهر بالشكل 2026-11.</p>}
    {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
    {ok && <Result resource={resource} reload={reload}>{(c) => <>
      <p>الحالة: <strong>{c.locked ? 'مقفول' : 'مفتوح'}</strong> · مشاكل مطابقة: <strong>{c.issue_count}</strong> · قيود مسودة: <strong>{c.draft_journal_count}</strong>{!c.locked && <> · {c.ready ? 'جاهز للإقفال' : 'مش جاهز للإقفال'}</>}</p> {/* حكم الجاهزية لشهر مفتوح بس — شهر مقفول مالهوش جاهزية إقفال (دفعة أرقام المالك 1، رِلي المنسق 2:39:39 م) */}
      {/* B8-09/B8-10: فتح الشهر للمالك بس في الإصدار الأول، والسطر بيقول المحال إليه. */}
      {!owner && <p className="hint">{c.locked ? 'فتح الشهر للمالك بس.' : 'إقفال الشهر للمالك بس.'}</p>}
      {owner && !c.locked && <>
        <button type="button" disabled={busy || !c.can_close} onClick={() => setConfirm('close')} {...reasonAttrs(closeReason(c, owner), 'close-reason')}>إقفال الشهر</button>
        {closeReason(c, owner) && <DisabledReason id="close-reason">{closeReason(c, owner)}</DisabledReason>}
      </>}
      {owner && c.locked && <>
        <label>سبب الفتح<input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></label>
        <div style={{ minHeight: '2.4em' }}>{reason.trim().length < 3 && <DisabledReason id="reopen-reason" tone="warn">اكتب سبب فتح الشهر، 3 حروف على الأقل. السبب هيتسجل باسمك.</DisabledReason>}</div>
        <div className="billing-form-footer"><button type="button" className="billing-secondary" disabled={busy || reason.trim().length < 3} onClick={() => setConfirm('reopen')} {...reasonAttrs(reason.trim().length < 3 ? 'اكتب سبب فتح الشهر، 3 حروف على الأقل. السبب هيتسجل باسمك.' : null, 'reopen-reason')}>فتح الشهر</button></div>
      </>}
      {confirm && <p role="group" aria-label="تأكيد"><strong>{confirm === 'close' ? 'تأكيد إقفال ' : 'تأكيد فتح '}{c.period}؟</strong> {confirm === 'reopen' && <span>فتح الشهر بيسمح بتعديل قيود اتقفلت. تكمل؟</span>} <button type="button" className="primary-action" disabled={busy} onClick={() => void apply(c, confirm)}>أيوه</button> <button type="button" className="billing-secondary" disabled={busy} onClick={() => setConfirm(null)}>لأ</button></p>}
    </>}</Result>}
  </section>;
}
