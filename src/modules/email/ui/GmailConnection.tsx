// المرحلة 4: ربط Gmail للإرسال (OAuth بصلاحية الإرسال بس) من الإعدادات — للمالك. نفس طريقة ربط Google Drive.
import { useEffect, useRef, useState } from 'react';
import { api, errorText } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { formatInstant } from '../../../web/format';
import { ErrorState, LoadingState } from '../../../web/components';

const TEST: Record<string, string> = { testing: 'جاري الاختبار', connected: 'الاتصال شغال', failed: 'فشل الاتصال' };
type Status = { key_available: boolean; client_saved: boolean; client_id: string | null; from_address: string | null; from_name: string | null; linked: boolean; linking: boolean; error: string | null; linked_at: string | null; test_status: string; test_error: string | null; emails: Record<string, number> };
const RETURN_FLAG = 'wahy.gmailLink';
/** جوجل رجّع المتصفح هنا بعد صفحة الموافقة على Gmail (مش Drive — كل ربط ليه علامته). */
export function isGmailReturn(): boolean {
  try { const q = new URLSearchParams(window.location.search); return !!q.get('state') && (!!q.get('code') || !!q.get('error')) && sessionStorage.getItem(RETURN_FLAG) === '1'; } catch { return false; }
}

export function GmailConnection() {
  const { resource, reload } = useResource('gmail-connection', (s) => api<Status>('GET', '/email/connection', undefined, s));
  const [clientId, setClientId] = useState(''), [secret, setSecret] = useState(''), [from, setFrom] = useState(''), [name, setName] = useState('');
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null), [edit, setEdit] = useState(false);
  const d = resource.status === 'ready' ? resource.data : null;
  const redirectUri = window.location.origin + '/';
  const finished = useRef(false);
  useEffect(() => {
    if (finished.current || !isGmailReturn()) return;
    finished.current = true;
    const q = new URLSearchParams(window.location.search), code = q.get('code'), state = q.get('state');
    sessionStorage.removeItem(RETURN_FLAG); window.history.replaceState(null, '', '/');
    if (!code || !state) { setNotice({ ok: false, text: 'الربط اتلغى من صفحة جوجل.' }); return; }
    setBusy(true);
    api('POST', '/email/connection/finish', { code, state }).then(() => { setNotice({ ok: true, text: 'جوجل وافق. بنكمل الربط، ثواني.' }); reload(); }).catch((e) => setNotice({ ok: false, text: errorText(e) })).finally(() => setBusy(false));
  }, [reload]);
  useEffect(() => { if (!d?.linking) return; const t = setTimeout(reload, 3000); return () => clearTimeout(t); }, [d, reload]);
  const act = async (fn: () => Promise<void>) => { setBusy(true); setNotice(null); try { await fn(); reload(); } catch (e) { setNotice({ ok: false, text: errorText(e) }); } finally { setBusy(false); } };
  const saveClient = () => act(async () => {
    const body: Record<string, unknown> = { from_address: (from || d?.from_address || '').trim(), from_name: name.trim() || d?.from_name || undefined };
    if (clientId.trim()) body.client_id = clientId.trim();
    if (secret.trim()) body.client_secret = secret.trim();
    await api('POST', '/email/connection/client', body);
    setSecret(''); setEdit(false); setNotice({ ok: true, text: 'اتحفظ. اضغط «اربط Gmail» ووافق من حساب الأكاديمية.' });
  });
  const start = () => act(async () => { const r = await api<{ url: string }>('POST', '/email/connection/start', { redirect_uri: redirectUri }); sessionStorage.setItem(RETURN_FLAG, '1'); window.location.assign(r.url); });
  const copy = (v: string) => { void navigator.clipboard?.writeText(v); setNotice({ ok: true, text: 'اتنسخ.' }); };
  return <section className="billing-panel" aria-labelledby="gmail-h">
    <h3 id="gmail-h">الإيميل (Gmail)</h3>
    <p className="hint">الإيميلات بتتبعت من حساب Gmail بتاع الأكاديمية (مجاني). السيستم بياخد صلاحية «إرسال» بس، ومبيقراش أي إيميل.</p>
    {resource.status === 'loading' && <LoadingState />}{resource.status === 'error' && <ErrorState message={resource.message} retry={reload} />}
    {d && <dl className="backup-status">
      <dt>الحالة</dt><dd>{d.linked ? `مربوط${d.linked_at ? ' من ' + formatInstant(d.linked_at) : ''} · بيبعت من ${d.from_address}` : d.linking ? 'بنكمل الربط…' : 'مش مربوط'}</dd>
      <dt>الإيميلات</dt><dd>{Object.entries(d.emails ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'لسه مفيش'}</dd>
      {d.test_status !== 'not_tested' && <><dt>آخر اختبار</dt><dd>{TEST[d.test_status] ?? 'مش معروف'}{d.test_error ? ' · مشكلة مش معروفة' : ''}</dd></>}
    </dl>}
    {d?.error && <p role="alert" className="billing-notice">{d.error}</p>}
    {d && (!d.client_saved || edit) && <div className="drive-link">
      <ol className="drive-steps">
        <li>في <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud</a> بحساب الأكاديمية (ممكن نفس مشروع النسخ الاحتياطي)، فعّل <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com" target="_blank" rel="noreferrer">Gmail API</a>.</li>
        <li>في شاشة الموافقة (OAuth consent) اعمل Publish app عشان الربط ميقفش بعد 7 أيام.</li>
        <li>اعمل OAuth client من نوع Web application، وفي Authorized redirect URIs حط:
          <div className="drive-copy"><code dir="ltr">{redirectUri}</code><button type="button" className="billing-secondary" onClick={() => copy(redirectUri)}>انسخ</button></div></li>
      </ol>
      <div className="drive-fields">
        <label>معرّف التطبيق<input dir="ltr" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder={d.client_id ?? '1234-abc.apps.googleusercontent.com'} autoComplete="off" /></label>
        <label>المفتاح السري للتطبيق<input dir="ltr" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" /></label>
        <label>إيميل الإرسال (نفس حساب Gmail)<input dir="ltr" value={from} onChange={(e) => setFrom(e.target.value)} placeholder={d.from_address ?? 'admin@wahyacademy.online'} /></label>
        <label>اسم المرسل<input value={name} onChange={(e) => setName(e.target.value)} placeholder={d.from_name ?? 'Wahy Academy'} maxLength={60} /></label>
        <button type="button" disabled={busy} onClick={() => void saveClient()}>احفظ</button>
        {edit && <button type="button" className="billing-secondary" onClick={() => setEdit(false)}>إلغاء</button>}
      </div>
    </div>}
    {d?.client_saved && !edit && <div className="drive-actions">
      {!d.linked && <button type="button" disabled={busy || d.linking} onClick={() => void start()}>اربط Gmail</button>}
      {d.linked && <button type="button" className="billing-secondary" disabled={busy} onClick={() => void act(async () => { await api('POST', '/email/connection/test', {}); setNotice({ ok: true, text: 'بعتنا إيميل تجربة لعنوان الإرسال.' }); })}>ابعت إيميل تجربة</button>}
      {d.linked && <button type="button" className="billing-secondary" disabled={busy} onClick={() => void act(async () => { await api('DELETE', '/email/connection'); setNotice({ ok: true, text: 'اتفك الربط.' }); })}>فك الربط</button>}
      <button type="button" className="billing-secondary" disabled={busy} onClick={() => setEdit(true)}>غيّر البيانات</button>
    </div>}
    {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
  </section>;
}
