// أدوات مشتركة لشاشات المرحلة التانية: تنفيذ كتابة واحدة في المرة + رسالة نتيجة.
import { useState } from 'react';
import { api } from '../../../web/api';
import { useMutation } from '../../../web/useMutation';
import './conversations.css';

export function useAct(reload: () => void) {
  const mutation = useMutation(), [notice, setNotice] = useState<string | null>(null);
  const act = async <T,>(method: string, url: string, body: unknown, ok: string): Promise<T | null> => {
    setNotice(null);
    const r = await mutation.run(signal => api<T>(method, url, body, signal));
    if (r.status === 'success') { setNotice(ok); reload(); return r.data; }
    if (r.status === 'error' && r.code === 'conflict') reload();
    return null;
  };
  const busy = mutation.pending || mutation.uncertain;
  const Feedback = () => <>
    {notice && <p role="status" className="note">{notice}</p>}
    {mutation.message && <p role="alert" className="error">{mutation.message}</p>}
    {mutation.uncertain && <button type="button" className="link" onClick={() => { mutation.resetAfterReview(); setNotice(null); reload(); }}>راجعت الحالة، السماح بمحاولة جديدة</button>}
  </>;
  return { act, busy, Feedback, setNotice };
}

export const SEND_BLOCK_TEXT: Record<string, string> = {
  opt_out: 'الأسرة طلبت عدم التواصل',
  window_closed: 'نافذة الرد مقفولة (رسالة حرة ممنوعة، استخدم قالب)',
  us_marketing_block: 'قالب تسويقي لرقم أمريكي برّا نافذة الرد',
  no_whatsapp: 'مفيش رقم واتساب',
  family_closed: 'بطاقة الأسرة مقفولة أو متخفية',
  sending_disabled: 'الإرسال مقفول من إعدادات respond.io',
  provider_error: 'رفض من respond.io',
  opt_out_or_closed: 'بطاقة الأسرة اتقفلت أو طلبت عدم التواصل',
  not_connected: 'respond.io مش مربوط',
  template_unlinked: 'القالب مش مربوط باسم في respond.io',
  // Dot 19: منع بيئة staging (م202) كان بيطلع رمز خام للموظف — لازم عربي واضح يقول إن المنع مقصود وإن إعادة المحاولة مش هتنجح.
  staging_recipient_not_allowed: 'ممنوع على بيئة الاختبار: الرقم مش في قائمة السماح المعتمدة. متعيدش المحاولة، وبلّغ المسؤول.',
  production_outbound_disabled: 'العملية دي مقفولة على بيئة الاختبار وبتشتغل في الإنتاج بس.',
};
export const blockText = (k: string | null | undefined) => (k ? SEND_BLOCK_TEXT[k] ?? 'سبب مش معروف' : '');
export const CATEGORY_LABELS: Record<string, string> = { marketing: 'تسويقي', utility: 'خدمي', service: 'خدمة عملاء' };
export const MESSAGE_STATUS: Record<string, string> = { received: 'وصلت', queued: 'في الطابور', sent: 'اتبعت', failed: 'فشلت', blocked: 'ممنوعة' };
export interface Template { id: string; step_key: string; category: string; provider_name: string | null; language: string; body: string; active: number; updated_at: string }
const LANGUAGE_LABELS: Record<string, string> = { ar: 'عربي', en: 'إنجليزي' };
/** اسم القالب في القوايم: اسم المرحلة العربي (من labels) · الفئة · اللغة. مفيش مفاتيح خام (Gemini 92). */
export function templateLabel(t: Template, stages?: { key: string; label: string }[] | null): string {
  const name = stages?.find(l => l.key === t.step_key)?.label ?? 'قالب بدون اسم عربي';
  return `${name} · ${CATEGORY_LABELS[t.category] ?? 'فئة أخرى'} · ${LANGUAGE_LABELS[t.language] ?? 'لغة أخرى'}`;
}
/** قراءة قائمة من رد السيرفر بأمان (رد ناقص أو غلط = قائمة فاضية). */
export function items<T>(d: { items?: T[] } | null | undefined): T[] { return d && Array.isArray(d.items) ? d.items : []; }
