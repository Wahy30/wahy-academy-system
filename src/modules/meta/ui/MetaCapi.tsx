// ربط ميتا CAPI والجماهير من شاشة الإعدادات (قاعدة v2.3): للمالك بس، التوكن write-only ومشفر، والاختبار/الإرسال jobs بعد الطلب.
import { useRef, useState, type FormEvent } from 'react';
import { api } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { ErrorState, LoadingState, StatusBadge } from '../../../web/components';
import { formatInstant } from '../../../web/format';
import { useAct } from '../../conversations/ui/shared';
import './metaConnection.css';

interface View {
  configured: boolean; key_available: boolean; has_token: boolean; dataset_id: string | null; waba_id: string | null; graph_version: string; test_event_code: string | null;
  capi_enabled: boolean; ads_only: boolean; paid_audience_id: string | null; current_audience_id: string | null;
  test_status: 'not_tested' | 'testing' | 'connected' | 'failed'; test_error: string | null; tested_at: string | null;
  events: { queued: number; sent: number; skipped: number; failed: number; last_sent_at: string | null };
  audiences: { key: 'paid' | 'current'; status: string; families_sent: number; started_at: string; finished_at: string | null; error: string | null }[];
}
const path = '/meta/capi';
const TEST: Record<View['test_status'], string> = { not_tested: 'لسه ما اتختبرش', testing: 'جاري الاختبار', connected: 'الاتصال شغال', failed: 'مش قادر أتصل' };
const ERR: Record<string, string> = { unauthorized: 'مفتاح الوصول مرفوض أو خلص وقته', permission: 'مفتاح الوصول مالوش صلاحية على مجموعة البيانات', dataset_mismatch: 'رقم مجموعة البيانات غلط', network: 'مشكلة شبكة', not_configured: 'الربط ناقص', rate_limited: 'ميتا طالبة نستنى' };
const RUN: Record<string, string> = { running: 'شغالة', done: 'اتحدثت', failed: 'فشلت', empty: 'مفيش أسر تتبعت', superseded: 'اتلغت' };
const AUD: Record<'paid' | 'current', string> = { paid: 'الأسر اللي دفعت (بذرة المشابه 1%)', current: 'العملاء الحاليين (للاستبعاد)' };

export function MetaCapi() {
  const { resource, reload } = useResource<View>('meta-capi', s => api('GET', path, undefined, s));
  const { act, busy, Feedback } = useAct(reload);
  const token = useRef<HTMLInputElement>(null);
  const [f, setF] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState(false);
  const raw = resource.status === 'ready' ? resource.data : null;
  // ردود ناقصة (نسخة قديمة من السيرفر) متكسرش الشاشة.
  const d: View | null = raw ? { ...raw, events: Object.assign({ queued: 0, sent: 0, skipped: 0, failed: 0, last_sent_at: null }, raw.events ?? {}), audiences: Array.isArray(raw.audiences) ? raw.audiences : [] } : null;
  const val = (k: keyof View) => f[k] ?? String((d?.[k] as string | null) ?? '');
  const field = (k: keyof View) => ({ value: val(k), onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }), disabled: busy, dir: 'ltr' as const });
  function save(e: FormEvent) {
    e.preventDefault(); if (!d || busy) return;
    const body: Record<string, unknown> = {};
    const t = token.current?.value.trim() ?? ''; if (t) body.access_token = t;
    for (const k of ['dataset_id', 'waba_id', 'test_event_code', 'paid_audience_id', 'current_audience_id', 'graph_version'] as const) if (f[k] !== undefined) body[k] = f[k].trim() || (k === 'graph_version' ? undefined : null);
    if (token.current) token.current.value = '';
    void act('POST', path, body, 'اتحفظ. اختبر الاتصال.').then(() => setF({}));
  }
  return <section className="card meta-connection" dir="rtl" aria-labelledby="capi-title">
    <header className="meta-connection-header"><div><h3 id="capi-title">ميتا: ربط التحويلات والجماهير</h3><p className="hint">بيتبعت لميتا: عميل مؤهل، تجربة محجوزة، تجربة حضرت، ودفع بقيمته. رقم وإيميل ولي الأمر بس ومشفرين. مفيش أي بيانات عن الطفل.</p></div>{d && <StatusBadge>{d.capi_enabled ? 'الإرسال شغال' : d.configured ? 'محفوظ (الإرسال مقفول)' : 'مش مربوط'}</StatusBadge>}</header>
    {resource.status === 'loading' && <LoadingState />}{resource.status === 'error' && <ErrorState message={resource.message} retry={reload} />}
    {d && <>
      {!d.key_available && <p role="alert" className="error">مفتاح التشفير مش متظبط على السيستم لسه. الحفظ مقفول لحد وقتها.</p>}
      <dl className="meta-connection-status">
        <div><dt>اختبار الاتصال</dt><dd>{TEST[d.test_status]}{d.test_error && ` · ${ERR[d.test_error] ?? 'مشكلة مش معروفة'}`}{d.tested_at && ` (${formatInstant(d.tested_at)})`}</dd></div>
        <div><dt>الأحداث</dt><dd>اتبعت {d.events.sent} · مستني {d.events.queued} · اتخطى {d.events.skipped} · فشل {d.events.failed}{d.events.last_sent_at && ` · آخر إرسال ${formatInstant(d.events.last_sent_at)}`}</dd></div>
        {d.test_event_code && <div><dt>وضع الاختبار</dt><dd>الأحداث بتروح لـ Test Events في Events Manager بس (الكود {d.test_event_code}). امسح الكود عشان التشغيل الفعلي.</dd></div>}
        {d.audiences.map(a => <div key={a.key}><dt>{AUD[a.key]}</dt><dd>{RUN[a.status] ?? 'مش معروف'} · {a.families_sent} أسرة · {formatInstant(a.finished_at ?? a.started_at)}{a.error && ` · ${ERR[a.error] ?? 'مشكلة مش معروفة'}`}</dd></div>)}
      </dl>
      <p className="hint">مفتاح الوصول مش بيظهر تاني بعد الحفظ. سيب الخانة فاضية عشان تحتفظ بالقديم. {d.has_token ? 'مفتاح الوصول محفوظ.' : ''}</p>
      <form noValidate className="meta-connection-form" onSubmit={save} autoComplete="off">
        <label>مفتاح الوصول (Access token) من System User فيه ads_management<input ref={token} dir="ltr" type="password" autoComplete="new-password" minLength={8} maxLength={4096} disabled={busy || !d.key_available} required={!d.has_token} /></label>
        <label>رقم مجموعة البيانات (Dataset / Pixel)<input inputMode="numeric" pattern="[0-9]{1,32}" required {...field('dataset_id')} /></label>
        <label>معرّف حساب واتساب للأعمال (WhatsApp Business Account ID) للأحداث اللي جاية من إعلان واتساب<input inputMode="numeric" pattern="[0-9]{0,32}" {...field('waba_id')} /></label>
        <label>كود اختبار الأحداث (Test event code)، اختياري لأول تجربة<input pattern="[A-Za-z0-9_]{0,40}" {...field('test_event_code')} /></label>
        <label>رقم جمهور «اللي دفعوا»<input inputMode="numeric" pattern="[0-9]{0,32}" {...field('paid_audience_id')} /></label>
        <label>رقم جمهور «العملاء الحاليين»<input inputMode="numeric" pattern="[0-9]{0,32}" {...field('current_audience_id')} /></label>
        <label>Graph API version<input pattern="v[0-9]{1,3}\.0" {...field('graph_version')} /></label>
        <button type="submit" disabled={busy || !d.key_available}>{d.configured ? 'حفظ التعديل' : 'حفظ الربط'}</button>
      </form>
      <div className="meta-connection-actions">
        <button type="button" disabled={busy || !d.configured || d.test_status === 'testing'} onClick={() => void act('POST', path + '/test', {}, 'اتطلب الاختبار. حدّث الحالة بعد دقيقة.')}>اختبار الاتصال</button>
        <button type="button" disabled={busy || !d.configured} onClick={() => void act('POST', path, { capi_enabled: !d.capi_enabled }, d.capi_enabled ? 'اتقفل الإرسال.' : 'اتفعّل الإرسال (كل 5 دقايق).')}>{d.capi_enabled ? 'إيقاف إرسال التحويلات' : 'تفعيل إرسال التحويلات'}</button>
        <button type="button" disabled={busy || !d.configured} onClick={() => void act('POST', path, { ads_only: !d.ads_only }, 'اتحفظ.')}>{d.ads_only ? 'ابعت كمان للأسر اللي مش من إعلان' : 'ابعت للأسر اللي من إعلان بس'}</button>
        {d.events.failed > 0 && <button type="button" disabled={busy} onClick={() => void act('POST', path + '/retry', {}, 'اترجعت للطابور.')}>إعادة إرسال الفاشل ({d.events.failed})</button>}
        {(['paid', 'current'] as const).map(k => <button key={k} type="button" disabled={busy || !d.has_token || !(k === 'paid' ? d.paid_audience_id : d.current_audience_id)} onClick={() => void act('POST', `${path}/audiences/${k}/sync`, {}, 'بدأت المزامنة.')}>تحديث {AUD[k]}</button>)}
        <button type="button" className="link" onClick={reload}>تحديث الحالة</button>
        {d.has_token && <button type="button" className="meta-disconnect" disabled={busy} onClick={() => setConfirm(true)}>فصل الربط</button>}
      </div>
      {confirm && <div className="meta-confirm"><p>هيتحذف مفتاح الوصول ويتقفل الإرسال. السجل بيفضل محفوظ. الغي مفتاح الوصول من Business Manager كمان.</p>
        <div className="meta-connection-actions"><button type="button" className="meta-disconnect" disabled={busy} onClick={() => { setConfirm(false); void act('DELETE', path, {}, 'اتفصل الربط.'); }}>تأكيد الفصل</button><button type="button" className="link" onClick={() => setConfirm(false)}>إلغاء</button></div></div>}
      <p className="hint">الجماهير: اعمل جمهورين «Custom audience» من نوع «Customer list» فاضيين في Ads Manager وحط أرقامهم هنا. السيستم بيحدثهم كل يوم اتنين (وبالزرار)، ومش بيبعت أي أسرة طلبت عدم التواصل. المشابه 1% بيتعمل مرة من Ads Manager على جمهور «اللي دفعوا».</p>
    </>}
    <Feedback />
  </section>;
}
