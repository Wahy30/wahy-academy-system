import { useState, type FormEvent } from 'react';
import { api, errorText, type Me } from '../../../web/api';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';

/** حسابي: تغيير كلمة السر + تفعيل 2FA (اختياري لغير المالك والإدارة). */
export function Account({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const [pw, setPw] = useState({ current: '', next: '' });
  const [enroll, setEnroll] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try {
      await fn();
      setMsg(ok);
      return true;
    } catch (e) {
      setMsg(errorText(e));
      return false;
    }
  };

  // B8-17: أول شرط ناقص بس — الزرار معطّل بس بسبب مقروء.
  const pwReason = !pw.current && !pw.next ? 'اكتب كلمة السر الحالية والجديدة.'
    : pw.next.length < 10 ? 'اكتب كلمة السر الجديدة، 10 حروف على الأقل.'
    : !pw.current ? 'اكتب كلمة السر الحالية.'
    : null;

  async function changePw(e: FormEvent) {
    e.preventDefault();
    if (await run(() => api('POST', '/auth/password', pw), 'اتغيرت كلمة السر، واتقفلت جلساتك التانية.')) setPw({ current: '', next: '' });
  }
  async function confirm(e: FormEvent) {
    e.preventDefault();
    if (await run(() => api('POST', '/auth/2fa/enroll/confirm', { code }), 'اتفعل التحقق بخطوتين.')) {
      setEnroll(null);
      onChanged();
    }
  }

  return (
    <section>
      <h2>حسابي</h2>
      {msg && <p className="note">{msg}</p>}
      {/* proposed by engineer, ChatGPT and Gemini; owners have NOT seen it */}
      <form noValidate className="card inline-form" onSubmit={changePw}>
        <h3>تغيير كلمة السر</h3>
        <input type="password" aria-label="الحالية" placeholder="الحالية" dir="ltr" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} required />
        <input type="password" aria-label="الجديدة (10 حروف على الأقل)" placeholder="الجديدة (10 حروف على الأقل)" dir="ltr" autoComplete="new-password" minLength={10} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} required />
        <button type="submit" disabled={!!pwReason} {...reasonAttrs(pwReason, 'pw-reason')}>حفظ</button>
        {pwReason && <DisabledReason id="pw-reason">{pwReason}</DisabledReason>}
      </form>
      <div className="card">
        <h3>التحقق بخطوتين</h3>
        {me.user.totp_enabled ? (
          <p>مفعّل. لو الموبايل ضاع، المالك يقدر يلغيه من شاشة المستخدمين.</p>
        ) : enroll ? (
          <form noValidate className="inline-form" onSubmit={confirm}>
            <p>حط المفتاح ده في تطبيق المصادقة (إدخال يدوي):</p>
            <code className="secret" dir="ltr">{enroll.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
            {/* proposed by engineer, ChatGPT and Gemini; owners have NOT seen it */}
            <input inputMode="numeric" pattern="\d{6}" maxLength={6} aria-label="الكود" placeholder="الكود" dir="ltr" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required />
            <button type="submit">تأكيد</button>
          </form>
        ) : (
          <><p>الحالة: مش مفعّل</p><button type="button" onClick={() => void run(async () => setEnroll(await api('POST', '/auth/2fa/enroll')), '')}>
            تفعيل التحقق بخطوتين
          </button></>
        )}
      </div>
    </section>
  );
}
