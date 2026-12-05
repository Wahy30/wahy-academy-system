// Monthly exchange rate screen (master plan M5). Reference only: nothing here converts or sums USD and EGP. Owner writes, owner/admin reads.
import './billing.css';
import { useState } from 'react';
import { api, errorText, HttpError, type Me } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { Result, Table } from './parts';
import { canChangePeriodLock, canReadLedgerReports } from './ledger-reports-client';
import { formatDate } from '../../../web/format';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';

export interface RateRow { id: string; from_currency: string; to_currency: string; effective_date: string; rate_scaled: number; rate_scale: number; created_by: string; created_at: string }
const CUR = ['USD', 'EGP'] as const;
/** "51.25" -> 51250000. Exact string math, at most 6 decimals, no floats. Null when invalid or not positive. */
export function scaleRate(text: string): number | null {
  const m = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(text.trim()); if (!m) return null;
  const n = Number(m[1]) * 1_000_000 + Number((m[2] ?? '').padEnd(6, '0'));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
export const showRate = (scaled: number, scale: number) => { const s = String(scaled).padStart(7, '0'), cut = s.length - Math.log10(scale); return (s.slice(0, cut) + '.' + s.slice(cut)).replace(/0+$/, '').replace(/\.$/, '.0'); };
/** تثبيت عدد المنازل العشرية جوه العمود (رِلي المنسق 2:39:42 م — مراجعة الفلوس): كل الصفوف بتتعبّى لأطول كسور ظاهر، من غير ما رقم يفقد دقته. */
export const alignRates = (rows: readonly RateRow[]) => { const texts = rows.map((x) => showRate(x.rate_scaled, x.rate_scale)); const maxFrac = texts.reduce((m, t) => Math.max(m, (t.split('.')[1] ?? '').length), 0); return texts.map((t) => { const [w, f = ''] = t.split('.'); return w + '.' + f.padEnd(maxFrac, '0'); }); };
const today = () => new Date().toISOString().slice(0, 10);
// رسائل التعارض المسموح عرضها من الخادم (قائمة بيضاء — نص الخادم الخام ميتعرضش أبدًا)
const JUMP_CONFLICT = 'rate differs from the last rate by more than 3%: explicit confirmation required';
const FX_CONFLICTS: Record<string, string> = {
  [JUMP_CONFLICT]: 'السعر مختلف عن آخر سعر بأكتر من 3%، لو متأكد إنه صح، فعّل خانة التأكيد وسجّل تاني.',
  'an automatic rate is available for that day': 'فيه سعر تلقائي معتمد لليوم ده. ميصحش تسجيل سعر يدوي.',
};

export function ExchangeRates({ me }: { me: Me }) {
  if (!canReadLedgerReports(me)) return <p role="alert">الصفحة مش متاحة لحسابك.</p>;
  const owner = canChangePeriodLock(me);
  const [from, setFrom] = useState<string>('USD'), [date, setDate] = useState(today()), [rate, setRate] = useState(''), [src, setSrc] = useState<'cbe' | 'bank' | 'other'>('cbe'), [reference, setReference] = useState(''), [busy, setBusy] = useState(false), [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null), [key, setKey] = useState(() => crypto.randomUUID()), [confirmLarge, setConfirmLarge] = useState(false), [askConfirm, setAskConfirm] = useState(false);
  const to = from === 'USD' ? 'EGP' : 'USD', scaled = scaleRate(rate), dateOk = /^\d{4}-\d{2}-\d{2}$/.test(date);
  // سبب التعطيل مكتوب في سطر ظاهر (B8) — واحد بس، أول حاجة ناقصة.
  const saveReason = busy ? 'الطلب شغال دلوقتي.' : scaled === null ? 'اكتب السعر الأول (رقم موجب، 6 أرقام بعد العلامة كحد أقصى).' : !dateOk ? 'اختار تاريخ السريان.' : reference.trim().length < 3 ? 'اكتب مرجع السعر (3 حروف على الأقل).' : null;
  const { resource, reload } = useResource(['exchange-rates', me.user.id, from].join(':'), (s) => api<{ rates: RateRow[] }>('GET', `/billing/exchange-rates?from_currency=${from}&to_currency=${to}`, undefined, s));
  async function save() {
    if (scaled === null || !dateOk) return;
    setBusy(true); setNotice(null); setAskConfirm(false);
    try { await api('POST', '/billing/exchange-rates', { from_currency: from, to_currency: to, effective_date: date, rate_scaled: scaled, source: 'manual_' + src, reference: reference.trim(), confirm_large_change: confirmLarge, idempotency_key: key }, undefined, FX_CONFLICTS); setNotice({ ok: true, text: 'السعر اتسجل.' }); setRate(''); setReference(''); setConfirmLarge(false); setKey(crypto.randomUUID()); }
    catch (e) { const text = errorText(e); setNotice({ ok: false, text }); if (e instanceof HttpError && e.safeConflictMessage === FX_CONFLICTS[JUMP_CONFLICT]) setAskConfirm(true); } // قفزة فوق 3% بتتعرف برسالة التعارض المخطط لها نفسها، مش بالنص المعروض (مراجعة جزء 18)
    finally { setBusy(false); reload(); }
  }
  return <section className="billing-screen">
    <div className="screen-heading"><div><h2>أسعار الصرف</h2><p className="billing-intro">للمرجع بس: الدولار والجنيه بيفضلوا منفصلين ومفيش جمع بينهم. السعر بيتسجل ومش بيتعدل. لو غلط سجّل سعر جديد بنفس التاريخ وهو اللي يتحسب.</p></div></div>
    <section className="billing-panel" aria-label="الأسعار">
      <div className="billing-fields"><label>من عملة<select value={from} onChange={(e) => setFrom(e.target.value)}>{CUR.map((c) => <option key={c} value={c}>{c}</option>)}</select></label><label>إلى<input value={to} readOnly dir="ltr" /></label></div>
      <Result resource={resource} reload={reload}>{(r) => r.rates.length === 0 ? <p className="billing-notice" role="status">مفيش أسعار مسجلة للزوج ده.</p> : <Table label="أسعار الصرف">
        <thead><tr><th scope="col">ساري من</th><th scope="col">السعر</th><th scope="col">اتسجل</th></tr></thead>
        <tbody>{(() => { const aligned = alignRates(r.rates); return r.rates.map((x, i) => <tr key={x.id}><td data-label="ساري من">{formatDate(x.effective_date)}</td><td data-label="السعر" dir="ltr">1 {x.from_currency} = {aligned[i]} {x.to_currency}</td><td data-label="اتسجل" title="يوم التسجيل بتوقيت UTC، مش بتوقيت القاهرة">{formatDate(x.created_at.slice(0, 10))}</td></tr>); })()}</tbody>
      </Table>}</Result>
    </section>
    {owner ? <section className="billing-panel" aria-label="تسجيل سعر">
      <h3>تسجيل سعر جديد</h3>
      <div className="billing-fields"><label>ساري من<input type="date" dir="ltr" value={date} onChange={(e) => setDate(e.target.value)} /></label><label>1 {from} = كام {to}<input dir="ltr" inputMode="decimal" placeholder="51.25" value={rate} onChange={(e) => setRate(e.target.value)} /></label><label>المصدر<select value={src} onChange={(e) => setSrc(e.target.value as 'cbe' | 'bank' | 'other')}><option value="cbe">البنك المركزي</option><option value="bank">بنك تاني</option><option value="other">مصدر تاني</option></select></label><label>المرجع<input dir="rtl" placeholder="مثال: نشرة البنك المركزي" value={reference} onChange={(e) => setReference(e.target.value)} /></label></div>
      {rate !== '' && scaled === null && <p role="alert" className="billing-notice">اكتب رقم موجب بحد أقصى 6 أرقام بعد العلامة.</p>}
      {askConfirm && <label className="billing-check"><input type="checkbox" checked={confirmLarge} onChange={(e) => setConfirmLarge(e.target.checked)} /> أأكد إن السعر ده صح مع إنه مختلف عن آخر سعر بأكتر من 3%</label>}
      {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
      <button type="button" disabled={busy || scaled === null || !dateOk || reference.trim().length < 3} {...reasonAttrs(saveReason, 'fx-save-reason')} onClick={() => void save()}>تسجيل</button>{saveReason && <DisabledReason id="fx-save-reason">{saveReason}</DisabledReason>}
    </section> : <p className="hint">تسجيل الأسعار للمالك بس.</p>}
  </section>;
}
