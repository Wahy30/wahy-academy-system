import './billing.css';
import { useState } from 'react';
import { CURRENCIES, type Currency } from '../../../contracts/types';
import { errorText, type Me } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { EmptyState, StatusBadge } from '../../../web/components';
import { Money, Result } from './parts';
import { parseMinor } from './money';
import { formatDate } from '../../../web/format';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';
import { canConfirmPrices, canTogglePackages, confirmPrice, createPrice, loadPrices, setPackageActive, withdrawPrice, type PackageView, type PriceView, type PricesData } from './prices-client';

const STATE_LABEL = { current: 'ساري', scheduled: 'هيبدأ', past: 'قديم' } as const;
const packageName = (p: PackageView) => `${p.lesson_minutes} دقيقة × ${p.lessons_per_week} في الأسبوع`;

export function Prices({ me }: { me: Me }) {
  const { resource, reload } = useResource('prices:' + me.user.id, (s) => loadPrices(me, s));
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true); setNotice(null);
    try { await fn(); setNotice({ ok: true, text: done }); reload(); } catch (e) { setNotice({ ok: false, text: errorText(e) }); } finally { setBusy(false); }
  }
  return <section className="billing-screen">
    <div className="screen-heading"><div><h2>الباقات والأسعار</h2><p className="billing-intro">كل سعر بيتسجل كنسخة جديدة بتاريخ بداية، والقديم بيفضل في السجل. الاشتراك بياخد السعر الساري يوم بدايته، والفاتورة في التشغيل الفعلي محتاجة سعر متأكد من المالك.</p></div></div>
    {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
    <Result resource={resource} reload={reload}>{(d) => <>
      <AddPrice me={me} data={d} busy={busy} onSave={(body) => act(() => createPrice(me, body), 'السعر اتسجل. محتاج تأكيد المالك.')} />
      {d.packages.length ? [...new Set(d.packages.map((p) => p.lesson_minutes))].sort((a, b) => a - b).map((minutes) => <PackageGroup key={minutes} me={me} minutes={minutes} packages={d.packages.filter((p) => p.lesson_minutes === minutes).sort((a, b) => a.lessons_per_week - b.lessons_per_week)} rows={d.rows} busy={busy}
        onToggle={(p, active) => act(() => setPackageActive(me, p, active), active ? 'الباقة اتفعلت.' : 'الباقة اتوقف بيعها. الاشتراكات القائمة متأثرتش.')}
        onConfirm={(r) => act(() => confirmPrice(me, r), 'السعر اتأكد.')}
        onWithdraw={(r) => act(() => withdrawPrice(me, r), 'السعر اتسحب.')} />) : <EmptyState message="مفيش باقات." />}
    </>}</Result>
  </section>;
}

function PackageGroup({ me, minutes, packages, rows, busy, onToggle, onConfirm, onWithdraw }: { me: Me; minutes: number; packages: PackageView[]; rows: PriceView[]; busy: boolean; onToggle: (p: PackageView, active: boolean) => void; onConfirm: (r: PriceView) => void; onWithdraw: (r: PriceView) => void }) {
  return <article className="billing-panel" aria-label={`باقات ${minutes} دقيقة`}>
    <header className="billing-panel-heading"><h3>حصة {minutes} دقيقة</h3></header>
    <div className="screen-table-scroll"><table className="price-table" aria-label={`أسعار باقات ${minutes} دقيقة`}>
      <thead><tr><th>الباقة</th><th>البيع</th><th>السعر الشهري</th><th>يبدأ من</th><th>حالة السعر</th><th>إجراءات</th></tr></thead>
      <tbody>{packages.map((p) => { const list = rows.filter((r) => r.package_id === p.id); return <tr key={p.id} aria-label={packageName(p)}>
        <td><span className="cell-main">{p.lessons_per_week} حصص في الأسبوع</span><span className="cell-sub">{packageName(p)}</span></td>
        <td>{p.active ? <StatusBadge>بتتباع</StatusBadge> : <StatusBadge>موقوفة</StatusBadge>}</td>
        <td>{list.length ? list.map((r) => <div key={r.id}><Money amount={r.amount} currency={r.currency} /></div>) : <span className="hint">مفيش سعر</span>}</td>
        <td>{list.map((r) => <div key={r.id}>{formatDate(r.effective_from)}</div>)}</td>
        <td>{list.map((r) => <div key={r.id} className="screen-actions"><StatusBadge>{STATE_LABEL[r.state]}</StatusBadge>{r.confirmed ? <StatusBadge>متأكد</StatusBadge> : <StatusBadge>مش متأكد</StatusBadge>}</div>)}</td>
        {/* مواصفة 4 Dec 2026: الأزرار بقت في «⋯» بدل ما تزحم الصف. */}
        <td><details className="row-menu"><summary aria-label={`إجراءات ${packageName(p)}`}>⋯</summary>
          <div className="row-menu-panel">
            {list.map((r) => <span key={r.id} className="screen-actions">
              {!r.confirmed && canConfirmPrices(me) && <button type="button" disabled={busy} onClick={() => onConfirm(r)}>تأكيد السعر</button>}
              {!r.confirmed && !r.in_use && <button type="button" className="billing-danger" disabled={busy} onClick={() => onWithdraw(r)}>سحب</button>}
            </span>)}
            {canTogglePackages(me) && p.updated_at && <button type="button" className="billing-secondary" disabled={busy} onClick={() => onToggle(p, !p.active)}>{p.active ? 'إيقاف البيع' : 'تفعيل البيع'}</button>}
          </div>
        </details></td>
      </tr>; })}</tbody>
    </table></div>
  </article>;
}

function AddPrice({ me, data, busy, onSave }: { me: Me; data: PricesData; busy: boolean; onSave: (b: { package_id: string; currency: Currency; amount: number; effective_from: string }) => void }) {
  const active = data.packages.filter((p) => p.active);
  const [pkg, setPkg] = useState(''), [currency, setCurrency] = useState<Currency>('USD'), [amount, setAmount] = useState(''), [from, setFrom] = useState(data.today);
  const minor = parseMinor(amount), valid = !!pkg && minor !== null && from >= data.today;
  // B8-08: أول شرط ناقص بس.
  const reason = !pkg ? 'اختار الباقة.' : minor === null ? 'اكتب مبلغ صحيح أكبر من صفر.'
    : from < data.today ? (me.user.role === 'owner' ? 'تاريخ بداية السعر لازم يكون النهارده أو بعده. السعر مش بينسحب لتاريخ فات من الشاشة دي.' : 'تاريخ بداية السعر لازم يكون النهارده أو بعده. لو السعر لازم ينسحب لتاريخ فات، كلّم المالك.')
    : null;
  return <form noValidate className="billing-form billing-panel" onSubmit={(e) => { e.preventDefault(); if (valid) onSave({ package_id: pkg, currency, amount: minor!, effective_from: from }); }}>
    <fieldset><legend>سعر جديد</legend><div className="billing-fields">
      <label>الباقة<select value={pkg} required onChange={(e) => setPkg(e.target.value)}><option value="">اختار</option>{active.map((p) => <option key={p.id} value={p.id}>{packageName(p)}</option>)}</select></label>
      <label>العملة<select value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
      <label>السعر الشهري<input inputMode="decimal" dir="ltr" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" aria-invalid={amount !== '' && minor === null} /></label>
      <label>يبدأ من (القاهرة)<input type="date" min={data.today} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
    </div>
    {reason && <DisabledReason id="price-reason">{reason}</DisabledReason>}
    <div className="billing-form-footer"><button type="submit" disabled={busy || !valid} {...reasonAttrs(reason, 'price-reason')}>حفظ السعر</button></div></fieldset>
  </form>;
}
