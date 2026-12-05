// Ahmed 29 Nov 2026: automatic encrypted backup copy to Google Drive, controlled from settings.
import { useEffect, useRef, useState } from 'react';
import { api, errorText, type Me } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { formatInstant } from '../../../web/format';
import { ConfigGroup } from '../../billing/ui/FinanceSettings';
import { ErrorState, LoadingState } from '../../../web/components';

type Link = { source: 'secrets' | 'screen' | null; client_saved: boolean; client_id: string | null; linked: boolean; linking: boolean; error: string | null; linked_at: string | null };
type Status = { enabled: boolean; every_days: number; keep_count: number; configured: boolean; missing: string[]; can_link: boolean; link: Link; last: { status: string; date: string | null; finished_at: string | null; files: number; rows: number; error: string | null } | null };
const RETURN_FLAG = 'wahy.driveLink';
/** True when Google just sent the browser back here after the consent page. */
export function isDriveReturn(): boolean {
  try { const q = new URLSearchParams(window.location.search); return !!q.get('state') && (!!q.get('code') || !!q.get('error')) && sessionStorage.getItem(RETURN_FLAG) === '1'; } catch { return false; }
}
const STATE: Record<string, string> = { not_configured: 'مستني ربط Google Drive', queued: 'في الطابور', running: 'شغالة دلوقتي', done: 'خلصت', failed: 'فشلت' };

export function BackupSettings({ me }: { me: Me }) {
  const { resource, reload } = useResource('backup:' + me.user.id, (s) => api<Status>('GET', '/settings/backup', undefined, s));
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false);
  const run = async () => { setBusy(true); setNotice(null); try { await api('POST', '/settings/backup/run', {}); setNotice({ ok: true, text: 'النسخة بدأت، وبتخلص على دفعات خلال الساعة الجاية.' }); reload(); } catch (e) { setNotice({ ok: false, text: errorText(e) }); } finally { setBusy(false); } };
  const d = resource.status === 'ready' ? resource.data : null;
  const link: Link = d?.link ?? { source: null, client_saved: false, client_id: null, linked: false, linking: false, error: null, linked_at: null };
  const [clientId, setClientId] = useState(''), [secret, setSecret] = useState(''), [editClient, setEditClient] = useState(false);
  const redirectUri = window.location.origin + '/';
  const finished = useRef(false);
  useEffect(() => {
    if (finished.current || !isDriveReturn()) return;
    finished.current = true;
    const q = new URLSearchParams(window.location.search), code = q.get('code'), state = q.get('state');
    sessionStorage.removeItem(RETURN_FLAG); window.history.replaceState(null, '', '/');
    if (!code || !state) { setNotice({ ok: false, text: 'الربط اتلغى من صفحة جوجل. اضغط «اربط Google Drive» تاني لما تحب.' }); return; }
    setBusy(true);
    api('POST', '/settings/backup/google/finish', { code, state }).then(() => { setNotice({ ok: true, text: 'جوجل وافق. بنكمل الربط دلوقتي، ثواني.' }); reload(); }).catch((e) => setNotice({ ok: false, text: errorText(e) })).finally(() => setBusy(false));
  }, [reload]);
  useEffect(() => { if (!link.linking) return; const t = setTimeout(reload, 3000); return () => clearTimeout(t); }, [d, reload]);
  const act = async (fn: () => Promise<void>) => { setBusy(true); setNotice(null); try { await fn(); } catch (e) { setNotice({ ok: false, text: errorText(e) }); } finally { setBusy(false); } };
  const saveClient = () => act(async () => { await api('POST', '/settings/backup/google/client', { client_id: clientId.trim(), client_secret: secret.trim() }); setSecret(''); setEditClient(false); setNotice({ ok: true, text: 'اتحفظ. اضغط «اربط Google Drive» ووافق من حساب جوجل بتاعك.' }); reload(); });
  const startLink = () => act(async () => { const r = await api<{ url: string }>('POST', '/settings/backup/google/start', { redirect_uri: redirectUri }); sessionStorage.setItem(RETURN_FLAG, '1'); window.location.assign(r.url); });
  const unlink = () => act(async () => { await api('POST', '/settings/backup/google/unlink', {}); setNotice({ ok: true, text: 'اتفك الربط. الملفات القديمة فاضلة في Drive.' }); reload(); });
  const copy = (v: string) => { void navigator.clipboard?.writeText(v); setNotice({ ok: true, text: 'اتنسخ.' }); };
  return <section className="billing-panel" aria-labelledby="backup-h">
    <header className="billing-panel-heading"><div><h3 id="backup-h">النسخ الاحتياطي</h3>
      <p className="hint">النسخ الأساسي تلقائي عند Cloudflare (النسخ الاحتياطي بنقطة زمنية): تقدر ترجّع القاعدة لأي لحظة في آخر 30 يوم. وفوقه نسخة مشفرة بتتبعت لـ Google Drive بتاعك.</p></div>
      {d && <button type="button" className="billing-secondary" disabled={busy || !d.configured} onClick={() => void run()}>اعمل نسخة دلوقتي</button>}</header>
    {resource.status === 'loading' && <LoadingState />}{resource.status === 'error' && <ErrorState message={resource.message} retry={reload} />}
    {d && <dl className="backup-status">
      <dt>ربط Google Drive</dt><dd>{link.linked ? `مربوط${link.linked_at ? ' من ' + formatInstant(link.linked_at) : ''} · الملفات في فولدر «Wahy Academy Backups»` : link.linking ? 'بنكمل الربط…' : 'لسه مش مربوط'}</dd>
      <dt>آخر نسخة</dt><dd>{d.last ? `${STATE[d.last.status] ?? 'مش معروف'}${d.last.date ? ' · ' + d.last.date : ''}${d.last.finished_at ? ' · خلصت ' + formatInstant(d.last.finished_at) : ''}${d.last.files ? ` · ${d.last.files} ملف` : ''}` : 'مفيش نسخة لسه'}</dd>
      {d.last?.error && <><dt>سبب الفشل</dt><dd>{d.last.error}</dd></>}
    </dl>}
    {d && d.can_link && link.source !== 'secrets' && <div className="drive-link">
      {link.error && <p role="alert" className="billing-notice">{link.error}</p>}
      {(!link.client_saved || editClient) && <>
        <h4>إعداد مرة واحدة (مجاني، حوالي 5 دقايق)</h4>
        <p className="hint">جوجل بيشترط إن كل سيستم يطلب إذن Drive يكون ليه «مفتاح تطبيق» من حساب جوجل بتاعك. ده اللي هتعمله مرة واحدة بس:</p>
        <ol className="drive-steps">
          <li>افتح <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud</a> بنفس حساب جوجل اللي عايز النسخ تتحفظ فيه، واعمل مشروع جديد (مثلًا Wahy Backup).</li>
          <li>فعّل <a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noreferrer">Google Drive API</a> للمشروع (زرار Enable).</li>
          <li>افتح <a href="https://console.cloud.google.com/auth/branding" target="_blank" rel="noreferrer">شاشة الموافقة (OAuth consent)</a>: اختار External، اكتب اسم التطبيق وإيميلك، وبعدين من Audience اضغط <b>Publish app</b>. لو سبتها Testing الربط هيقف بعد 7 أيام.</li>
          <li>افتح <a href="https://console.cloud.google.com/auth/clients/create" target="_blank" rel="noreferrer">Create OAuth client</a>: النوع Web application، وفي Authorized redirect URIs حط العنوان ده بالظبط:
            <div className="drive-copy"><code dir="ltr">{redirectUri}</code><button type="button" className="billing-secondary" onClick={() => copy(redirectUri)}>انسخ</button></div></li>
          <li>انسخ معرّف التطبيق والمفتاح السري للتطبيق وحطهم هنا:</li>
        </ol>
        <div className="drive-fields">
          <label>معرّف التطبيق<input dir="ltr" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="1234-abc.apps.googleusercontent.com" autoComplete="off" /></label>
          <label>المفتاح السري للتطبيق<input dir="ltr" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" /></label>
          <button type="button" disabled={busy || !clientId.trim() || !secret.trim()} onClick={() => void saveClient()}>احفظ</button>
          {editClient && <button type="button" className="billing-secondary" onClick={() => setEditClient(false)}>إلغاء</button>}
        </div>
      </>}
      {link.client_saved && !editClient && <div className="drive-actions">
        {!link.linked && <button type="button" disabled={busy || link.linking} onClick={() => void startLink()}>اربط Google Drive</button>}
        {link.linked && <button type="button" className="billing-secondary" disabled={busy} onClick={() => void unlink()}>فك الربط</button>}
        <button type="button" className="billing-secondary" disabled={busy} onClick={() => setEditClient(true)}>غيّر مفتاح التطبيق</button>
        {link.client_id && <small className="hint" dir="ltr">{link.client_id}</small>}
      </div>}
    </div>}
    {d && !d.can_link && !link.linked && <p className="hint">الربط بيعمله المالك من حسابه.</p>}
    {notice && <p role={notice.ok ? 'status' : 'alert'} className="billing-notice">{notice.text}</p>}
    <ConfigGroup me={me} group="general" />
  </section>;
}
