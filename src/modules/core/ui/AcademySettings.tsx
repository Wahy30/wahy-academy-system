import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../../web/api';
import type { AcademyInfo } from '../../billing/ui/invoice/invoice-image';
import { profileProblem } from '../../../shared/academy-profile';
import { normalizeAcademy } from '../../billing/ui/invoice/academy';

const FIELDS: { key: Exclude<keyof AcademyInfo, 'logo_has_name'>; label: string; hint?: string; dir?: 'ltr'; area?: boolean }[] = [
  { key: 'name', label: 'اسم الأكاديمية (عربي)' },
  { key: 'name_en', label: 'Academy name (English)', dir: 'ltr' },
  { key: 'logo_url', label: 'مسار الشعار', hint: 'مسار داخل الموقع يبدأ بـ / (الافتراضي /logo.png). الأفضل تغييره بزر «رفع شعار جديد» تحت.', dir: 'ltr' },
  { key: 'whatsapp', label: 'رقم واتساب', hint: 'مثال: +20 100 000 0000', dir: 'ltr' },
  { key: 'email', label: 'البريد الإلكتروني', dir: 'ltr' },
  { key: 'website', label: 'الموقع', hint: 'من غير http، مثال: www.example.com', dir: 'ltr' },
  { key: 'address', label: 'العنوان' },
  { key: 'payment_details', label: 'بيانات الدفع', hint: 'سطر لكل بيان. بتظهر في أسفل الفاتورة، ولو فاضية مش بتظهر.', area: true },
  { key: 'invoice_notes', label: 'ملاحظات تظهر أسفل الفاتورة', area: true },
];
/** بيانات الأكاديمية: المصدر الوحيد لاسم الأكاديمية والشعار والتواصل في الفواتير. للمالك فقط. الحقل الفاضي مش بيظهر في أي مستند. */
export function AcademySettings({ canEdit }: { canEdit: boolean }) {
  const [form, setForm] = useState<AcademyInfo | null>(null), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { const ac = new AbortController(); api<unknown>('GET', '/settings/academy', undefined, ac.signal).then(v => { if (!ac.signal.aborted) setForm(normalizeAcademy(v)); }).catch(() => { if (!ac.signal.aborted) setMsg({ ok: false, text: 'معرفتش أحمّل بيانات الأكاديمية، حاول تاني.' }); }); return () => ac.abort(); }, []);
  async function save(e: FormEvent) {
    e.preventDefault(); if (!form || busy || !canEdit) return;
    const bad = profileProblem(form);
    if (bad) { const f = FIELDS.find(x => x.key === bad); setMsg({ ok: false, text: f ? 'القيمة في حقل «' + f.label + '» مش صالحة. ' + (f.hint ?? 'راجع الصيغة والطول.') : 'راجع القيم اللي كتبتها.' }); return; }
    setBusy(true); setMsg(null);
    try { setForm(normalizeAcademy(await api<unknown>('PATCH', '/settings/academy', form))); setMsg({ ok: true, text: 'اتحفظ. الفواتير الجديدة هتقرأ البيانات دي.' }); }
    catch { setMsg({ ok: false, text: 'ما اتحفظش. راجع القيم: البريد والرقم والموقع بصيغة صحيحة والمسار يبدأ بـ /.' }); }
    finally { setBusy(false); }
  }
  const [logoBusy, setLogoBusy] = useState(false);
  async function uploadLogo(file: File) {
    if (!form || logoBusy || !canEdit) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { setMsg({ ok: false, text: 'الشعار لازم يكون PNG أو JPG أو WebP.' }); return; }
    if (file.size > 512 * 1024) { setMsg({ ok: false, text: 'حجم الشعار أكبر من 512 كيلوبايت. صغّر الصورة وجرّب تاني.' }); return; }
    setLogoBusy(true); setMsg(null);
    try {
      const dataUrl = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error('read')); r.readAsDataURL(file); });
      const data_base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      const after = normalizeAcademy(await api<unknown>('POST', '/settings/academy/logo', { data_base64 }, undefined, { 'image must be PNG, JPG or WebP': 'الشعار لازم يكون PNG أو JPG أو WebP.', 'image too large': 'حجم الشعار أكبر من 512 كيلوبايت.', 'body too large': 'حجم الشعار أكبر من المسموح.' }));
      setForm(after);
      setMsg({ ok: true, text: 'اترفع الشعار الجديد وبيظهر دلوقتي في الفاتورة وصفحة دخول ولي الأمر وهيدر السيستم.' });
    } catch { setMsg({ ok: false, text: 'معرفتش أرفع الشعار، حاول تاني.' }); }
    finally { setLogoBusy(false); }
  }
  return <section className="billing-panel" aria-labelledby="academy-h"><h3 id="academy-h">بيانات الأكاديمية</h3>
    <p className="invoice-note">الفواتير بتقرأ الاسم والشعار والتواصل من هنا. الحقل الفاضي مش بيظهر. التعديل للمالك بس.</p>
    {form && <form noValidate onSubmit={save} className="academy-form">
      {FIELDS.map(f => <label key={f.key}>{f.label}{f.area
        ? <textarea value={form[f.key]} maxLength={400} disabled={!canEdit || busy} onChange={e => setForm({ ...form, [f.key]: e.target.value })} />
        : <input value={form[f.key]} dir={f.dir} maxLength={200} disabled={!canEdit || busy} onChange={e => setForm({ ...form, [f.key]: e.target.value })} />}{f.hint && <small>{f.hint}</small>}</label>)}
      <label><span><input type="checkbox" checked={form.logo_has_name} disabled={!canEdit || busy} onChange={e => setForm({ ...form, logo_has_name: e.target.checked })} /> الشعار فيه اسم الأكاديمية</span><small>لو مفعّلة مش بيتكرر الاسم جنب الشعار في الفاتورة.</small></label>
      <div className="academy-logo-upload">
        <span>الشعار الحالي:</span> <img src={form.logo_url} alt="الشعار الحالي" style={{ maxHeight: 48, verticalAlign: 'middle' }} />
        {canEdit && <label className="invoice-secondary" style={{ display: 'inline-block' }}>{logoBusy ? 'بيترفع…' : 'رفع شعار جديد'}<input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={logoBusy || busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void uploadLogo(f); }} /></label>}
        <small>PNG أو JPG أو WebP بحد أقصى 512 كيلوبايت. PNG شفاف هو الأفضل. الافتراضي الشعار الشفاف للأكاديمية.</small>
      </div>
      {canEdit && <button type="submit" className="primary-action" disabled={busy}>{busy ? 'بيتحفظ…' : 'حفظ'}</button>}
    </form>}
    {msg && <p role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
  </section>;
}
