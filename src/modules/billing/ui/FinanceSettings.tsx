import './billing.css';
import { useEffect, useState } from 'react';
import { api, errorText, type Me } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { Result } from './parts';
import { canEditFinanceSettings, loadFinanceSettings, saveFinanceSetting, canManageLedgerSources, loadLedgerSources, setLedgerSource, type ConfigItem, type LedgerSource } from './finance-settings-client';

type Kind = 'bps' | 'money' | 'mode' | 'scope' | 'int' | 'toggle';
/** Display meta for known keys; unknown finance keys still show as plain integers. */
const META: Record<string, { label: string; kind: Kind; hint?: string }> = {
  'finance.invoice_discount_cap_bps': { label: 'أقصى خصم للإدارة على الفاتورة', kind: 'bps', hint: 'نسبة من إجمالي الفاتورة. الإدارة متقدرش تتخطاها.' },
  'finance.invoice_discount_owner_cap_bps': { label: 'أقصى خصم للمالك على الفاتورة', kind: 'bps' },
  'finance.sibling_discount_mode': { label: 'نوع خصم الأخوات', kind: 'mode' },
  'finance.sibling_discount_bps': { label: 'نسبة خصم الأخوات', kind: 'bps', hint: 'بتتطبق لما النوع «نسبة».' },
  'finance.sibling_discount_fixed_usd': { label: 'خصم الأخوات الثابت (دولار) لكل بند', kind: 'money', hint: 'بيتطبق لما النوع «مبلغ ثابت».' },
  'finance.sibling_discount_fixed_egp': { label: 'خصم الأخوات الثابت (جنيه) لكل بند', kind: 'money' },
  'finance.sibling_discount_scope': { label: 'خصم الأخوات على مين', kind: 'scope' },
  'finance.overdue_grace_days': { label: 'مهلة التأخير قبل اعتبار الفاتورة متأخرة (يوم)', kind: 'int' },
  'finance.backdate_days_sales': { label: 'أقصى أيام بأثر رجعي لطلب دفعة من المبيعات', kind: 'int' },
  'finance.future_skew_minutes': { label: 'سماحية الوقت المستقبلي للدفعة (دقيقة)', kind: 'int' },
  'finance.max_allocations': { label: 'أقصى عدد فواتير في تخصيص دفعة واحدة', kind: 'int' },
  'subscription.pause_reminder_days_before': { label: 'التنبيه قبل رجوع الإيقاف المؤقت بكام يوم', kind: 'int', hint: 'مهمة للمسؤول عن الأسرة عشان يفكّرها بميعاد الرجوع.' },
  'subscription.retry_key_retention_hours': { label: 'مدة حفظ مفاتيح إعادة المحاولة للاشتراكات (ساعة)', kind: 'int' },
  'crm_sales.reply_sla_minutes': { label: 'أقصى وقت رد على ولي الأمر (دقيقة شغل)', kind: 'int', hint: 'بعده بطاقة الأسرة بيتصعّد بمهمة للمسؤول.' },
  'crm_sales.work_start_hour': { label: 'بداية الشغل (ساعة بتوقيت القاهرة)', kind: 'int' },
  'crm_sales.work_end_hour': { label: 'نهاية الشغل (ساعة بتوقيت القاهرة)', kind: 'int' },
  'crm_sales.referral_ask_cooldown_days': { label: 'طلب ترشيح من نفس الأسرة مرة كل كام يوم', kind: 'int' },
  'academic.progress_report_fill_day': { label: 'يوم الشهر اللي بتطلع فيه مهمة كتابة تقرير التقدم', kind: 'int' },
  'academic.progress_report_send_days': { label: 'مهلة إرسال التقرير للأهل بعد كتابته (يوم)', kind: 'int' },
  'academic.progress_report_good_rating': { label: 'التقييم اللي يعتبر «تقرير كويس» (يقترح طلب ترشيح)', kind: 'int' },
  'academic.capacity_block_percent': { label: 'نسبة حد ساعات المدرس اللي بتمنع الحجز', kind: 'int' },
  'integrations.ai_enabled': { label: 'المساعد الذكي (Workers AI المجاني)', kind: 'toggle', hint: 'مسودات واقتراح أولوية وملخص أسبوعي. مفيش حاجة بتتبعت من غير موافقة.' },
  'integrations.ai_daily_neuron_limit': { label: 'الحد اليومي للمساعد (neurons)', kind: 'int', hint: 'الحد المجاني 10,000 في اليوم.' },
  'integrations.paylink_auto_on_invoice': { label: 'رابط دفع PayPal تلقائي مع كل فاتورة دولار', kind: 'toggle', hint: 'محتاج ربط PayPal متفعل. الدفع المؤكد بيوصل كطلب دفعة تراجعه الإدارة.' },
  'integrations.email_payment_link': { label: 'ابعت رابط الدفع لولي الأمر بالإيميل', kind: 'toggle', hint: 'محتاج ربط Gmail.' },
  'integrations.email_overdue_reminder': { label: 'إيميل تذكير لما الفاتورة تتأخر', kind: 'toggle' },
  'integrations.parent_portal_enabled': { label: 'بوابة ولي الأمر', kind: 'toggle', hint: 'متفتحهاش إلا بعد مراجعة سياسة الخصوصية مع متخصص قانوني.' },
  'crm_sales.email_followup_enabled': { label: 'متابعة أرقام أمريكا بالإيميل لما الواتساب يسكت', kind: 'toggle', hint: 'بديل الرسايل التسويقية الممنوعة على +1. كل إيميل فيه رابط إلغاء.' },
  'crm_sales.email_followup_after_days': { label: 'أول إيميل متابعة بعد كام يوم سكوت', kind: 'int' },
  'crm_sales.email_followup_every_days': { label: 'بين كل إيميل متابعة والتاني (يوم)', kind: 'int' },
  'crm_sales.email_followup_max': { label: 'أقصى عدد إيميلات متابعة للأسرة', kind: 'int' },
  'crm_sales.market_canada': { label: 'كندا جوه السوق المستهدف', kind: 'toggle', hint: 'الأرقام الكندية الجديدة مبتتعلمش «خارج السوق». الفوترة بتفضل بالدولار.' },
  'general.backup_drive_enabled': { label: 'النسخ الاحتياطي التلقائي على Google Drive', kind: 'toggle' },
  'general.backup_every_days': { label: 'النسخة كل كام يوم', kind: 'int' },
  'general.backup_keep_count': { label: 'عدد النسخ اللي تفضل على Drive', kind: 'int', hint: 'الأقدم بيتنقل لسلة Drive.' },
};
const ORDER = Object.keys(META);
const MODES = [['0', 'بدون خصم'], ['1', 'نسبة'], ['2', 'مبلغ ثابت']] as const; // صفر خصم الأخوات معناها «بدون خصم» مش حالة إيقاف (رِلي المنسق 2:41:30 م)
const SCOPES = [['1', 'كل طفل بعد الأعلى سعرًا'], ['2', 'كل الأطفال']] as const;
const TOGGLE = [['0', 'مش نشط'], ['1', 'نشط']] as const;
const choices = (k: Kind) => k === 'mode' ? MODES : k === 'scope' ? SCOPES : TOGGLE;
const toText = (kind: Kind, v: number) => kind === 'bps' ? String(v / 100) : kind === 'money' ? (v / 100).toFixed(2) : String(v);
function fromText(kind: Kind, t: string): number | null {
  const s = t.trim().replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660)).replace('٫', '.');
  if (kind === 'bps' || kind === 'money') { if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return null; const [w = '0', f = ''] = s.split('.'); return Number(w) * 100 + Number(f.padEnd(2, '0')); }
  return /^\d{1,9}$/.test(s) ? Number(s) : null;
}
const shown = (kind: Kind, v: number) => kind === 'bps' ? `${v / 100}%` : kind === 'money' ? (v / 100).toFixed(2) : kind === 'mode' ? MODES.find(([k]) => Number(k) === v)?.[1] ?? String(v) : kind === 'scope' ? SCOPES.find(([k]) => Number(k) === v)?.[1] ?? String(v) : kind === 'toggle' ? TOGGLE.find(([k]) => Number(k) === v)?.[1] ?? String(v) : String(v);

export function FinanceSettings({ me }: { me: Me }) {
  if (!canEditFinanceSettings(me)) return <p role="alert">الصفحة مش متاحة لحسابك.</p>;
  return <section className="billing-screen">
    <div className="screen-heading"><div><h2>إعدادات الحسابات</h2><p className="billing-intro">حدود الخصم وخصم الأخوات وباقي قيم الحسابات. كل تغيير محتاج سبب، وبيتسجل مين غيّره وإمتى.</p></div></div>
    <ConfigGroup me={me} group="finance" />
    <LedgerSources me={me} />
    <PortalPreview me={me} />
  </section>;
}
/** Staging only (host staging.*; the API also refuses outside APP_ENV=staging): the owner opens the parent portal as a fake family, no email, portal switch untouched. */
export function PortalPreview({ me }: { me: Me }) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null), [list, setList] = useState<{ id: string; name: string | null; invoices: number }[]>([]), [pick, setPick] = useState('');
  const show = me.user.role === 'owner' && window.location.hostname.startsWith('staging.');
  useEffect(() => { if (!show) return; const c = new AbortController(); api<{ families: { id: string; name: string | null; invoices: number }[] }>('GET', '/portal/preview-families', undefined, c.signal).then(r => { if (!c.signal.aborted) setList(r.families); }).catch(() => {}); return () => c.abort(); }, [show]);
  if (!show) return null;
  const open = async () => { setBusy(true); setErr(null); try { await api('POST', '/portal/preview', pick ? { family_id: pick } : {}); window.location.assign('/portal'); } catch (e) { setErr(errorText(e)); setBusy(false); } };
  return <section className="billing-panel" aria-label="معاينة بوابة ولي الأمر">
    <h3>معاينة بوابة ولي الأمر (staging بس)</h3>
    <p className="hint">بتفتح البوابة كأنك ولي أمر لأسرة وهمية (example.com / example.test). مفيش إيميل بيتبعت ومفتاح البوابة مبيتغيرش. الجلسة ساعتين. تقدر تختار أسرة معينة للتجربة.</p>
    {err && <p role="alert" className="billing-notice">{err}</p>}
    <label>أسرة التجربة<select value={pick} onChange={e => setPick(e.target.value)}><option value="">أنسب أسرة تلقائيًا (عليها فواتير)</option>{list.map(f => <option key={f.id} value={f.id}>{(f.name ?? 'أسرة تجريبية') + ' · ' + f.invoices + ' فاتورة'}</option>)}</select></label>
    <button type="button" className="primary-action" disabled={busy} onClick={() => void open()}>افتح معاينة البوابة</button>
  </section>;
}
/** Plain-language names for the ledger source codes; unknown codes show as the code itself. */
export const SOURCE_LABELS: Record<string, string> = {
  invoice: 'إصدار الفواتير', payment: 'تسجيل الدفعات', refund: 'المرتجعات', credit_note: 'الإشعارات الدائنة', credit_application: 'استخدام رصيد الأسرة',
  payment_reversal: 'عكس دفعة', expense: 'ترحيل المصروفات', expense_payment: 'سداد المصروفات', payroll_accrual: 'اعتماد استحقاق المدرسين',
  account_transfer: 'تحويل بين الحسابات', fx_conversion: 'تحويل عملة', gateway_fee: 'رسوم بوابة الدفع', opening_balance: 'رصيد افتتاحي', owner_contribution: 'إيداع من المالك', owner_drawing: 'مسحوبات المالك',
  payroll_payment: 'صرف مرتبات المدرسين', ad_spend: 'الصرف الإعلاني', journal_reversal: 'القيود العكسية (تصحيح)',
};
/** Owner-only switches for writing to the ledger. Off = confirm/post for that kind is refused; every change is audited. */
function LedgerSources({ me }: { me: Me }) {
  const allowed = canManageLedgerSources(me);
  const { resource, reload } = useResource(allowed ? 'ledger-sources:' + me.user.id : null, (s) => loadLedgerSources(me, s));
  const [pending, setPending] = useState<LedgerSource | null>(null), [busy, setBusy] = useState(false), [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  if (!allowed) return null;
  async function apply(src: LedgerSource) {
    setBusy(true); setNotice(null);
    try { await setLedgerSource(me, src, !src.active); setNotice({ ok: true, text: (src.active ? 'اتقفل: ' : 'اتشغّل: ') + (SOURCE_LABELS[src.code] ?? src.code) }); setPending(null); reload(); }
    catch (e) { setNotice({ ok: false, text: errorText(e) }); setPending(null); reload(); }
    finally { setBusy(false); }
  }
  return <section className="billing-panel" aria-label="مصادر دفتر الحسابات">
    <h3>مصادر دفتر الحسابات</h3>
    <p className="hint">لما المصدر يكون مقفول، تأكيد العملية دي (فاتورة، مصروف، استحقاق…) بيترفض ومفيش حاجة بتتسجل. للمالك بس، وكل تغيير بيتسجل باسمك ووقته.</p>
    <p className="hint">تنبيه: تشغيل «تسجيل الدفعات» معناه إن تسجيل أي دفعة بيبقى للمالك والإدارة بس.</p>
    {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
    <Result resource={resource} reload={reload}>{(rows) => <ul className="billing-settings">{rows.map((src) => <li key={src.code + ':' + src.updated_at}>
      {/* الاسم العربي بس؛ الكود الإنجليزي معرّف داخلي وممنوع يظهر (دفعة التعريب، بند ٣). */}
      <span>{SOURCE_LABELS[src.code] ?? 'مصدر مش معروف'}: <strong>{src.active ? 'نشط' : 'مقفول'}</strong></span>{' '}
      {pending?.code === src.code
        ? <><button type="button" className="primary-action" disabled={busy} onClick={() => void apply(src)}>{src.active ? 'أيوه، اقفله' : 'أيوه، شغّله'}</button> <button type="button" className="billing-secondary" disabled={busy} onClick={() => setPending(null)}>رجوع</button></>
        : <button type="button" className="billing-secondary" disabled={busy} onClick={() => { setNotice(null); setPending(src); }}>{src.active ? 'إقفال' : 'تشغيل'}</button>}
    </li>)}</ul>}</Result>
  </section>;
}
/** Registered int settings of one group (owner/admin with settings.manage). Each change needs a reason and is recorded. */
export function ConfigGroup({ me, group }: { me: Me; group: string }) {
  const { resource, reload } = useResource(canEditFinanceSettings(me) ? 'config-settings:' + group + ':' + me.user.id : null, (s) => loadFinanceSettings(me, s, group));
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  if (!canEditFinanceSettings(me)) return null;
  return <>
    {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
    <Result resource={resource} reload={reload}>{(items) => <div className="billing-settings">{[...items].sort((a, b) => (ORDER.indexOf(a.key) + 1 || 99) - (ORDER.indexOf(b.key) + 1 || 99)).map((it) =>
      <SettingRow key={it.key + ':' + it.value} item={it} onSave={async (v, reason) => { setNotice(null); try { await saveFinanceSetting(me, it, v, reason); setNotice({ ok: true, text: 'اتحفظ.' }); reload(); } catch (e) { setNotice({ ok: false, text: errorText(e) }); } }} />)}</div>}</Result>
  </>;
}
function SettingRow({ item, onSave }: { item: ConfigItem; onSave: (v: number, reason: string) => Promise<void> }) {
  const m = META[item.key] ?? { label: item.key, kind: 'int' as Kind }, [text, setText] = useState(toText(m.kind, item.value)), [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [tried, setTried] = useState(false);
  const v = fromText(m.kind, text), valid = v !== null && v >= item.min && v <= item.max && v !== item.value && reason.trim().length > 0 && reason.length <= 200;
  /** QA-I21: a refused save always says why, instead of doing nothing. */
  const problem = v === null ? 'القيمة مش صحيحة.' : v < item.min || v > item.max ? `القيمة لازم تكون بين ${shown(m.kind, item.min)} و${shown(m.kind, item.max)}.` : v === item.value ? 'القيمة زي الحالية، مفيش حاجة تتغير.' : reason.trim().length === 0 ? 'اكتب سبب التغيير قبل الحفظ.' : reason.length > 200 ? 'السبب أطول من 200 حرف.' : null;
  const input = m.kind === 'mode' || m.kind === 'scope' || m.kind === 'toggle'
    ? <select value={text} onChange={(e) => setText(e.target.value)}>{choices(m.kind).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
    : <input dir="ltr" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} aria-invalid={v === null || v < item.min || v > item.max} />;
  return <form noValidate className="billing-form billing-panel" aria-label={m.label} onSubmit={async (e) => { e.preventDefault(); setTried(true); if (!valid) return; setTried(false); setBusy(true); try { await onSave(v!, reason.trim()); } finally { setBusy(false); } }}>
    <fieldset><legend>{m.label}</legend>{m.hint && <p className="hint">{m.hint}</p>}
      <p className="hint">الحالي: <bdi dir="ltr">{shown(m.kind, item.value)}</bdi>{item.customized ? '' : ' (الافتراضي)'}</p>
      <div className="billing-fields"><label>القيمة الجديدة{m.kind === 'bps' ? ' (%)' : ''}{input}</label><label>السبب<input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} /></label></div>
      <div className="billing-form-footer">{tried && problem && <p role="alert" className="billing-notice">{problem}</p>}<button type="submit" disabled={busy}>حفظ</button></div>
    </fieldset>
  </form>;
}
