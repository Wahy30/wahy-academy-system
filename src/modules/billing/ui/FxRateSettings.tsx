// Automatic FX rate settings (master plan M44, M45, M49). Owner only. The source list is fixed in code; here the owner turns sources on or off, tests one, and can enter a manual rate when the automatic one is missing.
import './billing.css';
import { useState, useRef } from 'react';
import { api, errorText, type Me } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { Result, Table } from './parts';
import { canChangePeriodLock } from './ledger-reports-client';
import { scaleRate, showRate } from './ExchangeRates';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';

interface Src { code: string; label: string; url: string; attribution: { text: string; url: string } | null; enabled: boolean; updated_at: string | null }
interface Sources { sources: Src[]; last_rate: { effective_date: string; rate_scaled: number; status: string; source: string } | null }
const STATUS: Record<string, string> = { accepted: 'تلقائي', carried: 'مرحَّل من يوم سابق', manual: 'يدوي' };
const FROM: Record<string, string> = { cbe: 'البنك المركزي', bank: 'بنك', other: 'حاجة تانية' };
const today = () => new Date().toISOString().slice(0, 10);
export function FxRateSettings({ me }: { me: Me }) {
  if (!canChangePeriodLock(me)) return <p role="alert">الصفحة مش متاحة لحسابك.</p>;
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null), [tests, setTests] = useState<Record<string, string>>({});
  const [day, setDay] = useState(today()), [rate, setRate] = useState(''), [src, setSrc] = useState('cbe'), [ref, setRef] = useState(''), [big, setBig] = useState(false);
  const { resource, reload } = useResource('fx-sources:' + me.user.id, (s) => api<Sources>('GET', '/billing/fx-sources', undefined, s));
  const scaled = scaleRate(rate);
  // سبب التعطيل مكتوب في سطر ظاهر (B8) — واحد بس، أول حاجة ناقصة.
  const manualReason = busy ? 'الطلب شغال دلوقتي.' : scaled === null ? 'اكتب السعر الأول (رقم موجب، 6 أرقام بعد العلامة كحد أقصى).' : ref.trim().length < 3 ? 'اكتب مرجع السعر (3 حروف على الأقل).' : !/^\d{4}-\d{2}-\d{2}$/.test(day) ? 'اختار تاريخ السريان.' : null;
  const manualKey = useRef(crypto.randomUUID());
  async function run(op: () => Promise<unknown>, ok: string) {
    setBusy(true); setNotice(null);
    try { await op(); setNotice({ ok: true, text: ok }); } catch (e) { setNotice({ ok: false, text: errorText(e) }); } finally { setBusy(false); reload(); }
  }
  const test = async (code: string) => {
    setTests((t) => ({ ...t, [code]: 'بيجرب…' }));
    try { const r = await api<{ ok: boolean; rate_scaled: number | null; error: string | null }>('POST', '/billing/fx-sources/test', { code }); setTests((t) => ({ ...t, [code]: r.ok && r.rate_scaled ? 'شغال: 1 USD = ' + showRate(r.rate_scaled, 1_000_000) + ' EGP' : 'مش شغال (' + (r.error ?? '') + ')' })); }
    catch (e) { setTests((t) => ({ ...t, [code]: errorText(e) })); }
  };
  return <section className="billing-screen">
    <div className="screen-heading"><div><h2>مصدر سعر الصرف</h2><p className="billing-intro">السعر بيتجاب تلقائي مرة في اليوم من مصدرين متفقين (فرق أقل من 1%). لو اتغيّر أكتر من 3% بيتوقف لحد ما المالك يأكده. لازم مصدرين على الأقل يفضلوا شغالين. الدولار والجنيه مش بيتجمعوا.</p></div></div>
    {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
    <Result resource={resource} reload={reload}>{(d) => <>
      <section className="billing-panel" aria-label="المصادر">
        <h3>المصادر (قائمة ثابتة)</h3>
        <p className="hint">{d.last_rate ? 'آخر سعر: ' + d.last_rate.effective_date + ' — 1 USD = ' + showRate(d.last_rate.rate_scaled, 1_000_000) + ' EGP (' + (STATUS[d.last_rate.status] ?? 'مش معروف') + ')' : 'مفيش سعر لسه.'}</p>
        <Table label="مصادر سعر الصرف">
          <thead><tr><th scope="col">المصدر</th><th scope="col">الحالة</th><th scope="col">تجربة</th></tr></thead>
          <tbody>{d.sources.map((s) => <tr key={s.code}>
            <td>{s.label}{s.attribution && <><br /><a href={s.attribution.url} target="_blank" rel="noopener noreferrer">{s.attribution.text}</a></>}</td>
            <td>{s.enabled ? 'نشط' : 'مش نشط'} <button type="button" disabled={busy || !s.updated_at} {...reasonAttrs(busy || !s.updated_at ? 'استنى لما التحديث يخلص.' : null, 'fx-source-' + s.code)} onClick={() => void run(() => api('POST', '/billing/fx-sources/enable', { code: s.code, enabled: !s.enabled, expected_updated_at: s.updated_at }), s.enabled ? 'اتقفل المصدر.' : 'اتفتح المصدر.')}>{s.enabled ? 'إقفال' : 'تشغيل'}</button>{(busy || !s.updated_at) && <DisabledReason id={'fx-source-' + s.code}>استنى لما التحديث يخلص.</DisabledReason>}</td>
            <td><button type="button" onClick={() => void test(s.code)}>جرّب الاتصال</button> <span role="status">{tests[s.code]}</span></td>
          </tr>)}</tbody>
        </Table>
      </section>
      <section className="billing-panel" aria-label="سعر يدوي">
        <h3>سعر يدوي (لو الجلب التلقائي فشل)</h3>
        <p className="hint">بيتقبل بس لو مفيش سعر تلقائي سليم لليوم ده. لازم مصدر ومرجع. السعر اليدوي مش بيتغيّر ولا بيتحذف تلقائيًا.</p>
        <div className="billing-fields">
          <label>ساري من<input type="date" dir="ltr" value={day} onChange={(e) => setDay(e.target.value)} /></label>
          <label>1 USD = كام EGP<input dir="ltr" inputMode="decimal" placeholder="51.25" value={rate} onChange={(e) => setRate(e.target.value)} /></label>
          <label>المصدر<select value={src} onChange={(e) => setSrc(e.target.value)}>{Object.entries(FROM).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>المرجع<input value={ref} onChange={(e) => setRef(e.target.value)} /></label>
        </div>
        <label><input type="checkbox" checked={big} onChange={(e) => setBig(e.target.checked)} /> أؤكد إن الفرق عن آخر سعر أكتر من 3% (لو ده الحال)</label>
        {rate !== '' && scaled === null && <p role="alert" className="billing-notice">اكتب رقم موجب بحد أقصى 6 أرقام بعد العلامة.</p>}
        <button type="button" disabled={busy || scaled === null || ref.trim().length < 3 || !/^\d{4}-\d{2}-\d{2}$/.test(day)} {...reasonAttrs(manualReason, 'fx-manual-reason')} onClick={() => void run(async () => { await api('POST', '/billing/exchange-rates/manual', { effective_date: day, rate: scaled! / 1_000_000, source: src, reference: ref.trim(), confirm_large_change: big, idempotency_key: manualKey.current }); manualKey.current = crypto.randomUUID(); setRate(''); setRef(''); setBig(false); }, 'اتسجّل السعر اليدوي.')}>تسجيل السعر</button>{manualReason && <DisabledReason id="fx-manual-reason">{manualReason}</DisabledReason>}
      </section>
    </>}</Result>
  </section>;
}
