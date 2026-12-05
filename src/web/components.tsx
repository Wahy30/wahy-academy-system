import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Permission } from '../contracts/permissions';
import type { Me } from './api';
import { can } from './access';
import type { Label } from './labels';

export function PermissionGate({ me, permission, children }: { me: Me; permission: Permission; children: ReactNode }) {
  return can(me, permission) ? <>{children}</> : null;
}
export function PageHeader({ title, action, children }: { title: string; action?: ReactNode; children?: ReactNode }) {
  return <header className="screen-heading"><div><h2>{title}</h2>{children}</div>{action}</header>;
}
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
/** اسم مقروء، والمعرف الكامل صغير وتانوي (مقطوع بنقط في الشاشة، كامل في title والنص). */
export function NamedId({ name, id }: { name?: string | null; id: string }) { return name ? <><bdi dir="auto">{name}</bdi> <small className="cell-id named-id" dir="ltr" title={id}>{id}</small></> : <span className="cell-id named-id named-id-only" dir="ltr" title={id}>{id}</span>; }
export function NameText({ children }: { children: ReactNode }) { return <bdi dir="auto">{children === '[REDACTED]' ? 'مخفي بطلب صاحبه' : (children ?? 'بدون اسم')}</bdi>; } // '[REDACTED]' = القيمة المخزنة لأسرة اتمسحت بطلب (Gemini 78)
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
export function DataTable({ children, label, mobileCards = false }: { children: ReactNode; label: string; mobileCards?: boolean }) { return <div className={mobileCards ? "screen-table-scroll mobile-cards" : "screen-table-scroll"}><table aria-label={label}>{children}</table></div>; }
export function FilterBar({ children }: { children: ReactNode }) { return <div className="screen-filters">{children}</div>; }
export function StatusBadge({ children }: { children: ReactNode }) { return <span className="screen-badge">{children}</span>; }
export function LoadingState() { return <div className="loading-state"><p role="status">جاري التحميل…</p><div className="skeleton" aria-hidden="true">{[0,1,2,3,4,5].map(i => <span key={i} className="skeleton-row" />)}</div></div>; }
export function EmptyState({ message = 'مفيش بيانات مطابقة للبحث.' }: { message?: string }) { return <p className="hint" role="status">{message}</p>; }
/** message must come from errorText or fixed UI copy, never raw API errors.
 *  QA الموبايل 5 ديسمبر: التنبيه كان بيطلع برة الشاشة لما المستخدم عامل سكرول (top=-733 عند scrollY=1056)،
 *  ومفيش زر إغلاق فبيفضل معروض. الحل: بعد أي خطأ بنجيب التنبيه في الشاشة ونركّز عليه، وفيه زر إغلاق ظاهر. */
export function ErrorState({ message, retry }: { message: string; retry?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    setClosed(false);
    const el = ref.current;
    if (!el) return;
    // التنبيه لازم يبقى في الشاشة بعد أي خطأ (QA الموبايل 5 ديسمبر). السكرول بيتم بعد ما الصفحة ترسم،
    // والتركيز بيتاخد بس لو مفيش حاجة تانية متحددة: تحقق الحقول بيحدد الخانة الناقصة، فمنسحبهاش منه.
    const timer = setTimeout(() => {
      if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const active = document.activeElement;
      if (!active || active === document.body || active === el) el.focus({ preventScroll: true });
    }, 0);
    return () => clearTimeout(timer);
  }, [message]);
  if (closed) return null;
  return <div className="screen-error" role="alert" tabIndex={-1} ref={ref}>
    <p>{message}</p>
    {retry && <button type="button" className="link" onClick={retry}>تحديث البيانات</button>}
    <button type="button" className="link" aria-label="إغلاق التنبيه" onClick={() => setClosed(true)}>إغلاق</button>
  </div>;
}
/** عزل اتجاه لمدى رقمي (طلب أحمد 5 ديسمبر): «1-80 من 181» كانت بتتقرا «80-1» لأن الرقمين والشرطة واقعين في نص عربي.
 *  LRI (U+2066) و PDI (U+2069) بيعزلوا الرقم فترتيبه بيتحسب لوحده جوه أي اتجاه، من غير ما نغيّر اتجاه السطر. */
export const ltrIsolate = (value: string | number) => `\u2066${value}\u2069`;
/** أي مدى رقمي في السيستم يترسم من هنا: «من» و«إجمالي» برة العزل، والرقمين جواه. */
export function NumRange({ from, to, total, separator = 'من', suffix }: { from: string | number; to: string | number; total?: string | number; separator?: string; suffix?: string }) {
  return <span className="num-range">{ltrIsolate(`${from}-${to}`)}{total === undefined ? null : ` ${separator} ${ltrIsolate(total)}`}{suffix ? ` ${suffix}` : null}</span>;
}
export function LabelSelect({ label, value, options, onChange, required, disabled, id, message }: { label: string; value: string; options: readonly Label[]; onChange: (value: string) => void; required?: boolean; disabled?: boolean; id?: string; message?: string }) {
  return <label>{label}<select id={id} value={value} required={required} disabled={disabled} aria-invalid={message ? true : undefined} onChange={e => onChange(e.target.value)}><option value="">اختار</option>{options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}</select>{message && <span className="field-error">{message}</span>}</label>;
}
/** حقل تاريخ ووقت موحّد بتوقيت القاهرة (قرار المنسق 3:31 م): شكل واحد في كل الشاشات بدل حقول native متفرقة. */
export function CairoDateTimeField({ label, value, onChange, disabled, required }: { label: string; value: string; onChange: (value: string) => void; disabled?: boolean; required?: boolean }) {
  return <label>{label}<input type="datetime-local" dir="ltr" step={60} required={required} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)} /></label>;
}

/** تاريخ بس (بدون وقت) بتوقيت القاهرة — لحقول زي تاريخ الدفع اللي مش محتاجة ساعة (ملاحظة QA 5 ديسمبر). */
export function CairoDateField({ label, value, onChange, disabled, required }: { label: string; value: string; onChange: (value: string) => void; disabled?: boolean; required?: boolean }) {
  return <label>{label}<input type="date" dir="ltr" required={required} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)} /></label>;
}

export function ConfirmDialog({ title, children, busy = false, confirmDisabled = false, onCancel, onConfirm, confirmLabel = 'تأكيد' }: { title: string; children: ReactNode; busy?: boolean; confirmDisabled?: boolean; onCancel: () => void; onConfirm: () => void; confirmLabel?: string }) {
  const ref = useRef<HTMLDialogElement>(null), titleId = useId();
  useEffect(() => {
    const dialog = ref.current, previous = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  return <dialog ref={ref} className="screen-dialog" aria-labelledby={titleId} onCancel={e => { e.preventDefault(); if (!busy) onCancel(); }}>
    <h3 id={titleId}>{title}</h3>{children}<div className="screen-actions"><button type="button" disabled={busy || confirmDisabled} className="primary-action" onClick={onConfirm}>{confirmLabel}</button><button type="button" className="link" disabled={busy} onClick={onCancel}>رجوع</button></div>
  </dialog>;
}
