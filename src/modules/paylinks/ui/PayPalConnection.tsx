// المرحلة 4: ربط PayPal من الإعدادات (قاعدة v2.3) — للمالك بس. القيم السرية مبترجعش للشاشة أبدًا.
import { useState } from 'react';
import { api, errorText } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { formatInstant } from '../../../web/format';
import { ErrorState, LoadingState } from '../../../web/components';

type Status = { configured: boolean; key_available: boolean; mode: 'sandbox' | 'live'; enabled: boolean; test_status: string; test_error: string | null; tested_at: string | null; links: Record<string, number> };
const TEST: Record<string, string> = { not_tested: 'لسه ما اتجربش', testing: 'بنجرب…', connected: 'شغال', failed: 'فشل' };
const ERR: Record<string, string> = { unauthorized: 'بيانات الربط مرفوضة', not_found_at_provider: 'مش موجود عند مزود الخدمة' };

export function PayPalConnection() {
  const { resource, reload } = useResource('paypal-connection', (s) => api<Status>('GET', '/paylinks/connection', undefined, s));
  const [clientId, setClientId] = useState(''), [secret, setSecret] = useState(''), [mode, setMode] = useState<'sandbox' | 'live' | ''>('');
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const d = resource.status === 'ready' ? resource.data : null;
  const act = async (fn: () => Promise<void>) => { setBusy(true); setNotice(null); try { await fn(); reload(); } catch (e) { setNotice({ ok: false, text: errorText(e) }); } finally { setBusy(false); } };
  const save = (extra: Record<string, unknown> = {}) => act(async () => {
    const body: Record<string, unknown> = { ...extra };
    if (clientId.trim() || secret.trim()) { body.client_id = clientId.trim(); body.secret = secret.trim(); }
    if (mode) body.mode = mode;
    await api('POST', '/paylinks/connection', body);
    setSecret(''); setClientId(''); setNotice({ ok: true, text: 'اتحفظ.' });
  });
  return <section className="billing-panel" aria-labelledby="paypal-h">
    <h3 id="paypal-h">روابط الدفع (PayPal)</h3>
    <p className="hint">السيستم بيعمل فاتورة PayPal برابط دفع لفاتورة الدولار. لما PayPal يأكد إن الفلوس وصلت، بتظهر «طلب دفعة» في شاشة طلبات الدفع وتأكدها الإدارة بنفسها. مفيش بيانات بطاقة بتعدي على السيستم.</p>
    {resource.status === 'loading' && <LoadingState />}{resource.status === 'error' && <ErrorState message={resource.message} retry={reload} />}
    {d && <dl className="backup-status">
      <dt>الحالة</dt><dd>{d.configured ? (d.enabled ? 'متفعل' : 'متسجل ومش متفعل') : 'مش مربوط'} · {d.mode === 'live' ? 'حقيقي (Live)' : 'تجربة (Sandbox)'}</dd>
      <dt>اختبار الاتصال</dt><dd>{TEST[d.test_status] ?? 'مش معروف'}{d.test_error ? ' · ' + (ERR[d.test_error] ?? 'مشكلة مش معروفة') : ''}{d.tested_at ? ' · ' + formatInstant(d.tested_at) : ''}</dd>
      <dt>الروابط</dt><dd>{Object.entries(d.links ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'لسه مفيش'}</dd>
    </dl>}
    {d && !d.key_available && <p role="alert">السيستم مش متظبط للتشغيل: مفتاح التشفير ناقص. كلّم الإدارة.</p>}
    {d && <div className="drive-fields">
      <p className="hint">من <a href="https://developer.paypal.com/dashboard/applications" target="_blank" rel="noreferrer">PayPal Developer</a> اعمل تطبيق (App) في PayPal وابدأ بـ Sandbox، وانسخ معرّف التطبيق والمفتاح السري للتطبيق هنا. القيم بتتشفر ومبترجعش للشاشة.</p>
      <label>معرّف التطبيق<input dir="ltr" value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" placeholder={d.configured ? 'محفوظ. اكتب واحد جديد لو عايز تغيّره' : ''} /></label>
      <label>المفتاح السري للتطبيق<input dir="ltr" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" /></label>
      <label>البيئة<select value={mode || d.mode} onChange={(e) => setMode(e.target.value as 'sandbox' | 'live')}><option value="sandbox">تجربة (Sandbox)</option><option value="live">حقيقي (Live)</option></select></label>
      <button type="button" disabled={busy || (!d.configured && (!clientId.trim() || !secret.trim()))} onClick={() => void save()}>احفظ</button>
    </div>}
    {d?.configured && <div className="drive-actions">
      <button type="button" className="billing-secondary" disabled={busy || d.test_status === 'testing'} onClick={() => void act(async () => { await api('POST', '/paylinks/connection/test'); setNotice({ ok: true, text: 'الاختبار بدأ، ثواني وحدّث.' }); })}>اختبر الاتصال</button>
      <button type="button" className="billing-secondary" disabled={busy} onClick={() => void save({ enabled: !d.enabled })}>{d.enabled ? 'إيقاف الروابط' : 'فعّل الروابط'}</button>
      <button type="button" className="billing-secondary" disabled={busy} onClick={() => void act(async () => { await api('DELETE', '/paylinks/connection'); setNotice({ ok: true, text: 'اتفك الربط.' }); })}>فك الربط</button>
    </div>}
    {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
  </section>;
}
