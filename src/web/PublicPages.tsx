// المرحلة 4: صفحات عامة لولي الأمر (من غير حساب موظف): إلغاء إيميلات المتابعة، وبوابة ولي الأمر.
// اللغة الافتراضية عربي (إلا لو المتصفح إنجليزي أو اختيار محفوظ يقول غير كده) — القارئ الأول هو ولي الأمر. التوكن بيتشال من شريط العنوان أول ما الصفحة تفتح.
import { useEffect, useState } from 'react';
import { addDays } from '../shared/time';
import { clearLogoutPending, hasLogoutPending, markLogoutPending } from './logout-pending';
import { moneyText } from '../modules/billing/ui/money';

async function post(path: string, body: unknown): Promise<{ ok: boolean; status: number; json: any }> {
  try {
    const r = await fetch('/api' + path, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status, json: await r.json().catch(() => null) };
  } catch { return { ok: false, status: 0, json: null }; }
}
const TOKEN_KEY = 'wahy_portal_token';
/** توكن الرابط من العنوان (hash أو query) وتنضيف العنوان — من غير أي تخزين. */
function takeToken(): string | null {
  // مراجعة 4 Dec 2026: التوكن في جزء # بعد الرابط عشان ما يتسجلش في سجلات الـCDN؛ ?t= لسه مقبول للروابط القديمة.
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('t');
  const query = new URLSearchParams(window.location.search).get('t');
  // ?t= بيتنقل لـ#t= فورًا قبل أي نداء، والعنوان بيتنضّف — فالتوكن مش بيفضل في سجل المتصفح ولا في سجلات الـCDN.
  if (!hash && query) window.history.replaceState(null, '', window.location.pathname + '#t=' + encodeURIComponent(query));
  if (hash || query) window.history.replaceState(null, '', window.location.pathname);
  return hash ?? query;
}
/** توكن بوابة الأهل: نفس قراءة الرابط، وبيفضل محفوظ في sessionStorage لحد ما الفتح ينجح (إعادة التحميل مش بتضيّعه). */
function takePortalToken(): string | null {
  const t = takeToken();
  if (t) { try { sessionStorage.setItem(TOKEN_KEY, t); } catch { /* الوضع الخاص: مفيش تخزين */ } return t; }
  try { return sessionStorage.getItem(TOKEN_KEY); } catch { return null; }
}
function clearToken() { try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* الوضع الخاص */ } }
type Branding = { name: string; name_en: string; logo_url: string };
function useBranding(): Branding { // اللوجو والاسم من بيانات الأكاديمية في الإعدادات — نفس مصدر الفاتورة (الافتراضي الشعار الشفاف /logo.png)
  const [b, setB] = useState<Branding>({ name: '', name_en: '', logo_url: '/logo-96.png' });
  useEffect(() => {
    const ac = new AbortController();
    fetch('/api/portal/branding', { credentials: 'same-origin', cache: 'no-store', signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (j && typeof j.logo_url === 'string' && j.logo_url.startsWith('/') && !j.logo_url.startsWith('//') && !ac.signal.aborted) setB({ name: String(j.name ?? ''), name_en: String(j.name_en ?? ''), logo_url: j.logo_url }); })
      .catch(() => { /* الفشل يسيب الافتراضي */ });
    return () => ac.abort();
  }, []);
  return b;
}
const Shell = ({ children, ar = false, extra }: { children: React.ReactNode; ar?: boolean; extra?: React.ReactNode }) => {
  const b = useBranding();
  return <main className="public-page" dir={ar ? 'rtl' : 'ltr'} lang={ar ? 'ar' : 'en'}>
    <header className="sidebar-brand"><img src={b.logo_url} alt="" /><div><strong>{b.name_en || b.name || 'Wahy Academy'}</strong></div>{extra}</header>{children}</main>;
};

type Lang = 'en' | 'ar';
const LANG_KEY = 'wahy_portal_lang';
// الافتراضي إنجليزي إلا لو فيه اختيار محفوظ «العربية» (السلوك الأصلي — «عربي دايمًا» اترجع عنه كتغيير سلوك ومعروض على المنسق كقرار منفصل، رِلي 2:41:30 م).
// قرار المنسق (3:00:41 م): الافتراضي عربي من أول زيارة لأي متصفح، واختيار المستخدم نفسه (عربي أو إنجليزي) يتحفظ ويكسب.
/** اللغة الافتراضية لكل صفحة: بوابة الأهل إنجليزي (قرار أحمد ٥:٣٧ م)، صفحة إلغاء الاشتراك عربي (قرار المنسق ٣:٠٠ م). */
const readLang = (fallback: Lang = 'ar'): Lang => { try { const s = localStorage.getItem(LANG_KEY); return s === 'ar' || s === 'en' ? s : fallback; } catch { return fallback; } };
const pickLang = (l: Lang, set: (l: Lang) => void) => { set(l); try { localStorage.setItem(LANG_KEY, l); } catch { /* الوضع الخاص: الاختيار مش بيتفتكر */ } };
// لغة واتجاه الوسم <html> بيتبعوا لغة النص المعروض (قارئات الشاشة والمتصفح)، وبيرجعوا زي ما كانوا عند مغادرة الصفحة.
function useDocumentLang(lang: Lang) {
  useEffect(() => {
    const d = document.documentElement, prev = { lang: d.getAttribute('lang'), dir: d.getAttribute('dir') };
    d.setAttribute('lang', lang); d.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    return () => { for (const [k, v] of Object.entries(prev)) { if (v === null) d.removeAttribute(k); else d.setAttribute(k, v); } };
  }, [lang]);
}
const LangSwitch = ({ lang, set }: { lang: Lang; set: (l: Lang) => void }) =>
  <button type="button" className="lang-switch" data-lang-switch lang={lang === 'ar' ? 'en' : 'ar'} onClick={() => pickLang(lang === 'ar' ? 'en' : 'ar', set)}>{lang === 'ar' ? 'English' : 'العربية'}</button>;

const UNSUB = {
  en: { ask: 'Stop follow-up emails from Wahy Academy?', btn: 'Unsubscribe', done: 'You will not receive follow-up emails from us anymore. Messages about your existing classes and payments may still reach you.', bad: 'This link is not valid. Reply to any of our emails and we will remove you by hand.' },
  ar: { ask: 'مش عايز تستلم رسايل متابعة من أكاديمية وحي؟', btn: 'إلغاء الاشتراك', done: 'مش هتوصلك رسايل متابعة تاني. ممكن لسه توصلك رسايل عن حصصك ومدفوعاتك.', bad: 'الرابط ده مش شغّال. ردّ على أي إيميل مننا وهنلغي اشتراكك بإيدينا.' },
} as const;
export function Unsubscribe() {
  const [t] = useState(takeToken), [state, setState] = useState<'ready' | 'busy' | 'done' | 'bad'>(t ? 'ready' : 'bad');
  const [lang, setLang] = useState<Lang>(readLang), u = UNSUB[lang];
  useDocumentLang(lang);
  const go = async () => { setState('busy'); const r = await post('/email/unsubscribe', { t }); setState(r.ok ? 'done' : 'bad'); };
  return <Shell ar={lang === 'ar'} extra={<LangSwitch lang={lang} set={setLang} />}>
    {state === 'done' ? <p role="status">{u.done}</p>
      : state === 'bad' ? <p role="alert">{u.bad}</p>
      : <><p>{u.ask}</p><button type="button" disabled={state === 'busy'} onClick={() => void go()}>{u.btn}</button></>}
  </Shell>;
}

type MeView = { parent_first_name: string; timezone: string | null; children: { first_name: string }[]; lessons: { starts_at: string; duration_min: number; child: string; teacher: string }[];
  invoices: { period_start: string; period_end: string; due_date: string | null; currency: string; total: number; balance: number; pay_url: string | null }[];
  reports: { month: string; child: string; memorized_from: string | null; memorized_to: string | null; rating: number | null; surah_completed: boolean }[] };
const TXT = {
  en: { loading: 'Loading…', off: 'The family page is not available yet.', error: 'Something went wrong. Please try again.', outFail: 'Could not sign out. Check your connection and try again.', retry: 'Try again', stay: 'Stay signed in',
    badlink: 'This link is not valid or has expired. Request a new one.', linkUsed: 'This link was already used. Ask for a new one below and it will open here.', linkSuperseded: 'A newer link was sent to you. Use the latest email; an older link stops working when a new one is sent.', linkExpired: 'This link has expired. Ask for a new one below.', tooMany: 'Too many attempts from this connection. Wait a few minutes, then ask for a new link.', invalidEmail: 'Enter a valid email address, like name@example.com.', enter: 'Open my family page', enterHint: 'Tap the button to sign in. This link works once.', email: 'Email', send: 'Email me a link', signin: 'Enter the email you registered with the academy and we will send you a sign-in link.',
    sent: 'We received your request. Check your inbox and the spam folder. The link works once and is valid for 30 minutes.',
    unregistered: 'This email is not registered with us. Check that you typed it correctly, or contact the academy to register the right email.',
    limited: 'Too many attempts. Please wait a while and try again.',
    cooldown: 'We just sent a link. You can ask for another one in a moment.',
    back: 'Back', resend: 'Send the link again', wait: 'Wait', seconds: 's', hello: 'Assalamu alaikum', kids: 'Children', noKids: 'No children registered.',
    lessons: 'Upcoming lessons', noLessons: 'No lessons in the next two weeks.', with: 'with', min: 'min', invoices: 'Invoices', from: 'From', to: 'to', total: 'Total', paid: 'Settled or credited', remaining: 'remaining', due: 'Due', pay: 'Pay with PayPal', noInv: 'Nothing due. Thank you!',
    reports: 'Progress reports', memFrom: 'Memorized from', memTo: 'to', rating: 'Rating', surah: 'Completed a surah', noRep: 'No reports yet.', out: 'Sign out', switchTo: 'العربية', locale: 'en-US' },
  ar: { loading: 'بنحمّل…', off: 'صفحة الأسرة لسه مش شغّالة.', error: 'حصلت مشكلة. جرّب تاني بعد شوية، ولو اتكررت كلّم الأكاديمية.', outFail: 'مقدرناش نسجّل خروجك. اتأكد من النت وجرّب تاني.', retry: 'جرّب تاني', stay: 'خليك مسجّل دخول',
    badlink: 'الرابط ده مش شغّال أو خلصت مدته. اطلب رابط جديد.', linkUsed: 'الرابط ده اتفتح قبل كده. اطلب رابط جديد من تحت وهيفتح هنا.', linkSuperseded: 'اتبعتلك رابط أحدث، استخدم آخر إيميل وصلك. الرابط القديم بيتوقف لما ينزل رابط جديد.', linkExpired: 'الرابط ده خلصت مدته. اطلب رابط جديد من تحت.', tooMany: 'محاولات كتير من نفس الاتصال. استنى شوية وبعدين اطلب رابط جديد.', invalidEmail: 'اكتب إيميل صح، زي name@example.com.', enter: 'افتح صفحة الأسرة', enterHint: 'دوس على الزرار عشان تدخل. الرابط ده بيشتغل مرة واحدة.', email: 'الإيميل', send: 'ابعتلي رابط', signin: 'اكتب الإيميل اللي سجّلته في الأكاديمية وهنبعتلك رابط دخول.',
    sent: 'تم استلام طلب رابط الدخول. تحقق من بريدك ومجلد الرسائل غير المرغوب فيها. الرابط لمرة واحدة وصالح 30 دقيقة.',
    unregistered: 'هذا البريد غير مسجل لدينا. تأكد من كتابته صح، أو تواصل مع الأكاديمية لتسجيل البريد الصحيح.',
    limited: 'عدد المحاولات كتير. استنى شوية وجرّب تاني.',
    cooldown: 'لسه بعتنالك رابط. تقدر تطلب واحد تاني بعد لحظات.',
    back: 'رجوع', resend: 'إرسال الرابط مرة تانية', wait: 'استنى', seconds: 'ث', hello: 'السلام عليكم يا', kids: 'الأولاد', noKids: 'مفيش أولاد متسجّلين لسه.',
    lessons: 'الحصص الجاية', noLessons: 'مفيش حصص في الأسبوعين الجايين.', with: 'مع', min: 'دقيقة', invoices: 'الفواتير', from: 'من', to: 'إلى', total: 'قيمة الفاتورة', paid: 'اللي اتدفع', remaining: 'المتبقي', due: 'الاستحقاق', pay: 'ادفع بـ PayPal', noInv: 'مفيش مبالغ مستحقة عليك دلوقتي. شكرًا ليك!',
    reports: 'تقارير التقدم', memFrom: 'حفظ من', memTo: 'إلى', rating: 'التقييم', surah: 'خلّص سورة', noRep: 'لسه مفيش تقارير.', out: 'تسجيل الخروج', switchTo: 'English', locale: 'ar-u-nu-latn' },
} as const;

/** «2026-12» ← «ديسمبر 2026» (أو December 2026). أي صيغة غير معروفة بتتعرض زي ما هي. */
function monthName(m: string, locale: string): string {
  const x = /^(\d{4})-(\d{2})$/.exec(m);
  if (!x || +x[2]! < 1 || +x[2]! > 12) return m;
  return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(Date.UTC(+x[1]!, +x[2]! - 1, 1)));
}

export function Portal() {
  const [token] = useState(takePortalToken), [lang, setLang] = useState<Lang>(() => readLang('en')), t = TXT[lang];
  useDocumentLang(lang);
  const [view, setView] = useState<MeView | null>(null), [state, setState] = useState<'loading' | 'signin' | 'sent' | 'unregistered' | 'limited' | 'cooldown' | 'ready' | 'off' | 'error' | 'badlink' | 'retry' | 'logoutpending' | 'enter'>('loading'), [email, setEmail] = useState(''), [wait, setWait] = useState(0), [askError, setAskError] = useState<string | null>(null), [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const [logoutBusy, setLogoutBusy] = useState(false), [logoutFailed, setLogoutFailed] = useState(false);
  const load = async () => {
    try {
      const r = await fetch('/api/portal/me', { credentials: 'same-origin', cache: 'no-store' });
      if (r.status === 404) return setState('off');
      if (!r.ok) return setState('signin');
      setView(await r.json()); setState('ready');
    } catch { setState('error'); }
  };
  const boot = async () => {
    try {
    if (hasLogoutPending('portal')) { // خروج معلّق ← يتعاد الأول؛ لو فشل بنوقف زي شاشة الموظفين (مراجعة F2) ومابنكملش verify ولا تحميل بيانات
      const p = await post('/portal/logout', {});
      if (p.ok || p.status === 401) clearLogoutPending('portal');
      else return setState('logoutpending');
    }
    // مراجعة 4 Dec 2026 (نقطة ١): السيرفر هو اللي بيقرر — بيرجّع 200 للرابط الجديد، أو للرابط المستعمل
    // لو الكوكي الحالية اتعملت من نفس الرابط بالظبط. مفيش «نجاح /portal/me» بيعتبر دليل، ومفيش logout.
    // QA 4 Dec 2026 (أحمد: لينك جديد طلع «not valid»): التوكن مبيتستهلكش عند التحميل خالص.
    // معاينة الإيميل أو سكانر أو إعادة تحميل مش بتكمل الرابط؛ الاستهلاك بيحصل بعد ضغطة «افتح صفحة الأسرة» بس.
    if (token) {
      const live = await fetch('/api/portal/me', { credentials: 'same-origin', cache: 'no-store' }).catch(() => null);
      if (live && live.ok) { setView(await live.json()); return setState('ready'); } // جلسة سارية أصلًا: مفيش استهلاك
      if (live && live.status === 404) return setState('off');
      return setState('enter');
    }
    await load();
    } catch { setAskError(t.error); setState('signin'); } // الشبكة وقعت في الفتح: الفورم بتفضل موجودة برسالة
  };
  useEffect(() => { void boot(); }, []);
  // انتظار قبل «إرسال الرابط مرة تانية» (قرار أحمد ٥:٣٧ م): الزرار بيتفتح بعد العدّاد.
  useEffect(() => { if (wait <= 0) return; const t = setTimeout(() => setWait((w) => w - 1), 1000); return () => clearTimeout(t); }, [wait]);
  const ask = async () => {
    setAskError(null);
    const v = email.trim();
    // QA 4 Dec 2026: إيميل زي «abc» كان بيوصل لصفحة خطأ عامة والفورم بتختفي. بقى رسالة تحت الخانة والفورم بتفضل.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return setAskError(t.invalidEmail);
    let r: Awaited<ReturnType<typeof post>>;
    try { r = await post('/portal/login', { email: v }); } catch { return setAskError(t.error); }
    if (r.status === 404) return setState('off');
    const d = r.json as { status?: string; retry_after_seconds?: number } | null;
    if (r.status === 429) { setWait(Number(d?.retry_after_seconds) || 900); return setState('limited'); }
    if (r.status === 400) return setAskError(t.invalidEmail); // الخادم رفض الشكل
    if (!r.ok) return setAskError(t.error);
    if (d?.status === 'unregistered') return setState('unregistered');
    // العدّاد مبيزيدش لو حاول بدري: بياخد الأقل بين اللي فاضل واللي الخادم رجّعه.
    if (d?.status === 'cooldown') { const secs = Number(d.retry_after_seconds) || 120; setWait((w) => (w > 0 ? Math.min(w, secs) : secs)); return setState('cooldown'); }
    // العدّاد بيقرا من رد السيرفر (نفس نافذة الـcooldown) بدل رقم ثابت في الواجهة.
    if (d?.status === 'sent') { setWait(Number(d?.retry_after_seconds) || 120); return setState('sent'); }
    setState('error');
  };
  const enter = async () => {
    setVerifyMsg(null); setState('loading');
    try {
      const r = await post('/portal/verify', { t: token! });
      if (r.status === 404) return setState('off');
      // QA 4 Dec 2026: كل سبب ليه رسالته — مستعمل / منتهي / محاولات كتير / مشكلة مؤقتة — مش «الرابط منتهي» لكل فشل.
      if (!r.ok) {
        const reason = (r.json as { error?: { reason?: string } } | null)?.error?.reason;
        // 429 / 5xx / فشل شبكة: مشكلة مؤقتة — زرار «جرّب تاني» بنفس التوكن بدل ما اللينك يتحرق.
        if (r.status === 0 || r.status === 429 || r.status >= 500) { setVerifyMsg(r.status === 429 ? t.tooMany : t.error); return setState('retry'); }
        setVerifyMsg(reason === 'link_used' ? t.linkUsed : reason === 'link_superseded' ? t.linkSuperseded : reason === 'link_expired' ? t.linkExpired : t.badlink);
        return setState('badlink');
      }
      clearToken();
      await load();
    } catch { setAskError(t.error); setState('signin'); }
  };
  const out = async () => {
    if (logoutBusy) return;
    setLogoutBusy(true); setLogoutFailed(false); markLogoutPending('portal');
    const r = await post('/portal/logout', {});
    if (r.ok || r.status === 401) { clearLogoutPending('portal'); setView(null); setState('signin'); } // 401 = الجلسة أصلًا منتهية
    else setLogoutFailed(true); // الطلب فشل ← البيانات تفضل ظاهرة مع تنبيه، مش «سجّلت خروجك»
    setLogoutBusy(false);
  };
  const tz = view?.timezone ?? undefined;
  const day = (d: string | null) => { if (!d) return ''; try { return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { timeZone: 'UTC', dateStyle: 'long' }).format(new Date(d + 'T00:00:00.000Z')); } catch { return d; } }; // Gemini 123: نفس الشكل الطويل «20 فبراير 2027»
  // الحصص: «الخميس 3 ديسمبر، 8:30 ص» — من غير فواصل زايدة، وبأرقام لاتينية في العربي (ar-u-nu-latn في locale).
  const when = (iso: string) => {
    try {
      const parts = new Intl.DateTimeFormat(t.locale, { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }).formatToParts(new Date(iso));
      const g = (k: string) => parts.find((x) => x.type === k)?.value ?? '';
      return `${g('weekday')} ${g('day')} ${g('month')}${lang === 'ar' ? '،' : ','} ${g('hour')}:${g('minute')} ${g('dayPeriod')}`;
    } catch { return iso; }
  };
  // رسالة الخطأ/الحالة بقت جوه نفس الشاشة تحت الخانة؛ والزرار بيتقفل بس في الحالات اللي الإرسال فيها مش ممكن دلوقتي.
  const inlineError = askError ?? (state === 'badlink' ? (verifyMsg ?? t.badlink) : state === 'unregistered' ? t.unregistered : state === 'limited' ? t.limited : null);
  const inlineStatus = state === 'sent' ? t.sent : state === 'cooldown' ? t.cooldown : null;
  const sendLocked = (state === 'sent' || state === 'cooldown' || state === 'limited') && wait > 0;
  const emailField = <label>{t.email} <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254} autoComplete="email" aria-invalid={inlineError ? true : undefined} /></label>;
  return <Shell ar={lang === 'ar'} extra={<LangSwitch lang={lang} set={setLang} />}>
    {state === 'loading' && <p role="status">{t.loading}</p>}
    {state === 'off' && <p>{t.off}</p>}
    {state === 'enter' && <>
      <p>{t.enterHint}</p>
      <button type="button" onClick={() => void enter()}>{t.enter}</button>
    </>}
    {state === 'error' && <p role="alert">{t.error}</p>}
    {state === 'retry' && <>
      <p role="alert">{verifyMsg ?? t.error}</p>
      <button type="button" onClick={() => void enter()}>{t.retry}</button>
    </>}
    {state === 'logoutpending' && <>
      <p role="alert">{t.outFail}</p>
      <button type="button" onClick={() => { setState('loading'); void boot(); }}>{t.retry}</button>
      <button type="button" onClick={() => { clearLogoutPending('portal'); setState('loading'); void boot(); }}>{t.stay}</button></>}
    {(state === 'signin' || state === 'badlink' || state === 'sent' || state === 'unregistered' || state === 'limited' || state === 'cooldown') && <form noValidate onSubmit={(e) => { e.preventDefault(); if (sendLocked) return; void ask(); }}>
      {state === 'signin' && <p>{t.signin}</p>}
      {emailField}
      {/* قرار أحمد 4 Dec 2026: كل رسائل مسار الدخول inline تحت خانة الإيميل في نفس الشاشة — مفيش صفحة تانية ولا زرار رجوع. */}
      {inlineError && <span className="field-error" role="alert">{inlineError}</span>}
      {inlineStatus && <p className="hint" role="status">{inlineStatus}</p>}
      {sendLocked && <span className="hint">{t.wait} {wait} {t.seconds}</span>}
      {/* «حد المحاولات»: مفيش إرسال ممكن دلوقتي، فالزرار بيتشال خالص بدل ما يبقى معطّل بلا فايدة. */}
      {state !== 'limited' && <button type="submit" disabled={sendLocked}>{state === 'sent' || state === 'cooldown' ? t.resend : t.send}</button>}
    </form>}
    {state === 'ready' && view && <>
      <h1>{t.hello} <bdi>{view.parent_first_name}</bdi></h1>
      <section><h2>{t.kids}</h2>{view.children.length ? <ul>{view.children.map((ch, i) => <li key={i}><bdi>{ch.first_name}</bdi></li>)}</ul> : <p>{t.noKids}</p>}</section>
      <section><h2>{t.lessons}</h2>{view.lessons.length ? <ul>{view.lessons.map((l, i) => <li key={i}><bdi>{when(l.starts_at)}</bdi> · <bdi>{l.child}</bdi>{l.teacher ? <> · {t.with} <bdi>{l.teacher}</bdi></> : null} · <bdi>{l.duration_min}</bdi> {t.min}</li>)}</ul> : <p>{t.noLessons}</p>}</section>
      <section><h2>{t.invoices}</h2>{view.invoices.length ? <ul>{view.invoices.map((i, k) => <li key={k}>{t.from} <bdi>{day(i.period_start)}</bdi> {t.to} <bdi>{day(addDays(i.period_end, -1))}</bdi> · {t.total} <bdi dir="ltr">{moneyText(i.total, i.currency)}</bdi> · {t.paid} <bdi dir="ltr">{moneyText(i.total - i.balance, i.currency)}</bdi> · {t.remaining} <bdi dir="ltr">{moneyText(i.balance, i.currency)}</bdi>{i.due_date ? <> · {t.due} <bdi>{day(i.due_date)}</bdi></> : null}{i.pay_url && <> · <a href={i.pay_url} target="_blank" rel="noreferrer noopener">{t.pay}</a></>}</li>)}</ul> : <p>{t.noInv}</p>}</section>
      <section><h2>{t.reports}</h2>{view.reports.length ? <ul>{view.reports.map((r, k) => <li key={k}><bdi>{monthName(r.month, t.locale)}</bdi> · <bdi>{r.child}</bdi>{r.memorized_from ? <> · {t.memFrom} <bdi>{r.memorized_from}</bdi>{r.memorized_to ? <> {t.memTo} <bdi>{r.memorized_to}</bdi></> : null}</> : null}{r.rating ? <> · {t.rating} <bdi dir="ltr">{r.rating}/5</bdi></> : null}{r.surah_completed ? ` · ${t.surah}` : ''}</li>)}</ul> : <p>{t.noRep}</p>}</section>
      {logoutFailed && <p role="alert">{t.outFail}</p>}
      <button type="button" disabled={logoutBusy} onClick={() => void out()}>{t.out}</button>
    </>}
  </Shell>;
}
