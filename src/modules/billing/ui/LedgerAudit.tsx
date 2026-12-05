// Audit view (master plan M25). Owner only: who switched a ledger source, closed or reopened a month (with the reason), or changed an account, and when.
import './billing.css';
import { useState } from 'react';
import { api, type Me } from '../../../web/api';
import { VOID_REASONS } from './client';
import { SOURCE_LABELS } from './FinanceSettings';
import { TYPES } from './LedgerAccounts';
import { useResource } from '../../../web/useResource';
import { Pager, Result, Table } from './parts';
import { canChangePeriodLock } from './ledger-reports-client';
import { periodMonthText } from '../../../web/format';
import { moneyText } from './money';

export interface AuditEvent { id: string; at: string; actor: string; actor_name: string | null; entity: string; action: string; source_code: string | null; account_code: string | null; reference?: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null; reason?: string | null }
// مقترح دوت (رِلي المنسق 3:01 م، بند 7 — قسم «مقترح صياغة سجل المراجعة»):
// كل سطر يبدأ بالكيان والكود بعد الاسم معزول LTR؛ الانتقالات «من … إلى …»؛ الاسم وقت الحدث من لقطة الحدث فقط —
// لو مش متسجل، الكود مرة واحدة مع «الاسم وقت الحدث غير مسجّل»، مش اسم القاموس الحالي.
const LRI = '\u2066', PDI = '\u2069';
const on = (v: unknown) => (v === 1 || v === true ? 'نشط' : v === 0 || v === false ? 'مقفول' : 'مش محدد'); // مصادر الدفتر: نشط/مقفول — قيمة ناقصة ≠ مقفول (رِلي المنسق 2:41:30 م)
const onAcc = (v: unknown) => (v === 1 || v === true ? 'نشط' : v === 0 || v === false ? 'مش نشط' : 'مش محدد'); // الحسابات: نشط/مش نشط
const eventLabel = (e: AuditEvent): string | null => (typeof e.after?.label === 'string' ? e.after.label : typeof e.before?.label === 'string' ? e.before.label : null);
// اسم الكيان: الاسم العربي بس (قرار المنسق 7:25 م — الكود متاح في audit_log لمن يتبع مشكلة، مش على شاشة المالك).
// لقطة الحدث أولًا؛ لو ناقصة، اسم القاموس العربي للنوع + «الاسم وقت الحدث غير مسجّل»؛ كود خام ممنوع يوصل للمستخدم.
const entityName = (e: AuditEvent, code: string | null, dict?: Record<string, string>): string => {
  const label = eventLabel(e);
  if (label) return label;
  if (code && dict?.[code]) return `${dict[code]}: الاسم وقت الحدث مش مسجّل`;
  return 'الاسم وقت الحدث مش مسجّل';
};
// أحداث الفاتورة (رِلي المنسق 7:13 م): المرجع معزول LTR، والسبب من النص الحر أولًا ثم تسمية الكود العربية — كود خام ممنوع.
// المرجع المعروض (رِلي المنسق 7:22 م): اللي اتسجّل جوه الحدث نفسه أولًا، وبعده الحالي من الجدول، ولو الاتنين غايبين «المرجع وقت الحدث غير مسجّل». ممنوع نشتق رقم من الـ id.
const refOf = (e: AuditEvent): string | null => (typeof e.after?.reference === 'string' && e.after.reference ? e.after.reference : null) ?? (e.reference ? e.reference : null);
const invoiceHead = (e: AuditEvent, kind: string): string => `${kind} ${refOf(e) ? `${LRI}${refOf(e)}${PDI}` : 'المرجع وقت الحدث مش مسجّل'}`;
// حالات الفاتورة بالعربي؛ قيمة ناقصة ≠ حالة معروفة.
const INVOICE_STATUS: Record<string, string> = { open: 'غير مسددة', partial: 'مسددة جزئيًا', paid: 'مسددة', void: 'ملغاة' };
const statusTransition = (e: AuditEvent): string => {
  const b = typeof e.before?.status === 'string' ? INVOICE_STATUS[e.before.status] ?? null : null;
  const a = typeof e.after?.status === 'string' ? INVOICE_STATUS[e.after.status] ?? null : null;
  if (b && a && b !== a) return ` الحالة اتغيّرت من ${b} إلى ${a}.`;
  if (a) return ` الحالة بعد التغيير: ${a}.`;
  return ' تفاصيل الحالة مش متاحة.';
};
const reasonPart = (e: AuditEvent): string => {
  const t = typeof e.after?.reason_text === 'string' && e.after.reason_text ? e.after.reason_text : null;
  if (t) return ` السبب: ${t}.`;
  const c = typeof e.after?.reason_code === 'string' ? e.after.reason_code : null;
  const label = c ? VOID_REASONS.find((r) => r[0] === c)?.[1] ?? null : null;
  return label ? ` السبب: ${label}.` : '';
};
export function describeEvent(e: AuditEvent): string {
  if (e.entity === 'invoices') {
    // الست أنواع الظاهرة في السجل (رِلي المنسق 7:23 م): إصدار، إلغاء، رجوع لمسودة، إعادة إصدار، عكس دفعة، إشعار دائن.
    // update/merge بتتخفى من السيرفر (محاسبة داخلية). credit_application لسه مفيهوش صفوف لكن ليه وصف حقيقي لما يظهر.
    const head = invoiceHead(e, 'فاتورة');
    if (e.action === 'void') return `${head}: اتلغت.${reasonPart(e)}`;
    if (e.action === 'return_to_draft') return `${head}: رجعت لمسودة.${reasonPart(e)}`;
    // قرار محاسبي 4 Dec 2026: البديلة بقت تاخد رقم جديد، والأصل بيفضل برقمه كمرجع للنسخة الملغاة.
    if (e.action === 'reissue') return `${head}: اتعملت مسودة بديلة برقم جديد، والأصل محفوظ برقمه كمرجع للنسخة الملغاة.${reasonPart(e)}`;
    if (e.action === 'create') return `${head}: اتصدرت.`;
    if (e.action === 'payment_reversal') return `${head}: اتعكست دفعة.${statusTransition(e)}`;
    if (e.action === 'credit_note') return `${head}: اتعمل إشعار دائن.${statusTransition(e)}`;
    if (e.action === 'credit_application') return `${head}: اتطبّق عليها رصيد دائن.${statusTransition(e)}`;
    // «تمت المراجعة» (أحمد 5 ديسمبر، المجموعة 2).
    if (e.action === 'review') return `${head}: اتراجعت.`;
    return `${head}: حدث مش موصوف في السجل. التفاصيل مش متاحة.`;
  }
  // P10-تكملة (QA المرحلة 2): الدفعات وتخصيصها وتطبيق الرصيد بقت تظهر في السجل بوصف عربي كامل.
  if (e.entity === 'payments') {
    const ref = typeof e.after?.reference === 'string' && e.after.reference ? e.after.reference : null;
    const head = `دفعة${ref ? ` ${LRI}${ref}${PDI}` : ' — المرجع وقت الحدث غير مسجّل'}`;
    const amt = typeof e.after?.amount === 'number' ? ` المبلغ: ${moneyText(e.after.amount, e.after.currency)}.` : '';
    if (e.action === 'create') return `${head}: اتسجلت.${amt}`;
    if (e.action === 'reverse') return `${head}: اتعكست.${amt}`;
    return `${head}: حدث مش موصوف في السجل. التفاصيل مش متاحة.`;
  }
  if (e.entity === 'payment_allocations') {
    const amt = typeof e.after?.amount === 'number' ? ` المبلغ: ${moneyText(e.after.amount, e.after.currency)}.` : '';
    if (e.action === 'create') return `تخصيص دفعة على فاتورة: اتسجل.${amt}`;
    return `تخصيص دفعة على فاتورة: حدث غير موصوف في السجل. التفاصيل غير متاحة.`;
  }
  if (e.entity === 'credit_applications') {
    const amt = typeof e.after?.amount === 'number' ? ` المبلغ: ${moneyText(e.after.amount, e.after.currency)}.` : '';
    if (e.action === 'create' || e.action === 'apply') return `تطبيق رصيد دائن على فاتورة: اتسجل.${amt}`;
    return `تطبيق رصيد دائن على فاتورة: حدث غير موصوف في السجل. التفاصيل غير متاحة.`;
  }
  // P10-تكملة (QA المرحلة 2): إنشاء وتأكيد الإشعار الدائن كانوا ناقصين من السجل.
  if (e.entity === 'credit_notes') {
    const amt = typeof e.after?.amount === 'number' ? ` المبلغ: ${moneyText(e.after.amount, e.after.currency)}.` : '';
    if (e.action === 'create') return `إشعار دائن: اتحفظ كمسودة.${amt}`;
    return `إشعار دائن: حدث غير موصوف في السجل. التفاصيل غير متاحة.`;
  }
  if (e.entity === 'credit_note_history') {
    const amt = typeof e.after?.credit_amount === 'number' && e.after.currency ? ` المبلغ: ${moneyText(e.after.credit_amount, e.after.currency)}.` : '';
    if (e.action === 'draft') return 'إشعار دائن: اتحفظ كمسودة.';
    if (e.action === 'confirmed') return `إشعار دائن: اتأكد واتطبق على الفاتورة.${amt}`;
    if (e.action === 'cancelled') return 'إشعار دائن: اتلغى.';
    return 'إشعار دائن: حدث غير موصوف في السجل. التفاصيل غير متاحة.';
  }
  if (e.entity === 'invoice_drafts') {
    // P10: حفظ المسودة كان مش ظاهر في السجل خالص (الكيان ماكانش في قايمة المسموح).
    if (e.action === 'create') return 'مسودة فاتورة: اتحفظت.';
    return 'مسودة فاتورة: حدث غير موصوف في السجل. التفاصيل غير متاحة.';
  }
  if (e.entity === 'invoice_draft_history') {
    if (e.action === 'cancelled') return 'مسودة فاتورة: اتلغت.';
    if (e.action === 'superseded') return 'مسودة فاتورة: اتبدلت بنسخة أحدث.';
    if (e.action === 'returned') return 'مسودة فاتورة: رجعت مسودة بعد المراجعة.';
    if (e.action === 'confirmed') return 'مسودة فاتورة: اتأكدت واتصدرت.';
    if (e.action === 'voided') return 'مسودة فاتورة: اتلغت بعد الإصدار.';
    return 'مسودة فاتورة: حدث غير موصوف في السجل. التفاصيل غير متاحة.';
  }
  if (e.entity === 'financial_source_types') {
    const head = `مصدر ${entityName(e, e.source_code, SOURCE_LABELS)}`;
    if (e.action === 'create') return `${head}: اتسجّل كمصدر ${on(e.after?.active)}.`;
    const b = on(e.before?.active), a = on(e.after?.active);
    if (b !== 'مش محدد' && a !== 'مش محدد') return `${head}: الحالة اتغيّرت من ${b} إلى ${a}.`;
    if (a !== 'مش محدد') return `${head}: الحالة بعد التغيير: ${a}. الحالة السابقة مش متاحة.`;
    return `${head}: الحالة اتغيّرت. تفاصيل الحالة مش متاحة.`;
  }
  if (e.entity === 'period_lock_actions') {
    const m = periodMonthText(String(e.after?.period ?? e.before?.period ?? ''));
    const why = typeof e.reason === 'string' && e.reason ? e.reason : typeof e.after?.reason === 'string' ? e.after.reason : null;
    const reason = why ? ` السبب: ${why}.` : '';
    return e.action === 'close' ? `اتقفل شهر ${m} للترحيل.${reason}` : `اتفتح شهر ${m} للترحيل من جديد.${reason}`;
  }
  if (e.entity === 'ledger_accounts') {
    if (e.action === 'create') {
      const type = typeof e.after?.account_type === 'string' ? (TYPES[e.after.account_type] ?? 'مش محدد') : 'مش محدد';
      const cash = e.after?.is_cash_type === 1 || e.after?.is_cash_type === true ? '، نقدي' : ''; // «نقدي» بس لو العلامة نفسها محفوظة
      return `حساب ${entityName(e, e.account_code)}: اتضاف كحساب ${type}${cash}، حالته ${onAcc(e.after?.active)}.`;
    }
    const beforeLabel = typeof e.before?.label === 'string' ? e.before.label : null;
    const afterLabel = typeof e.after?.label === 'string' ? e.after.label : null;
    const head = `حساب ${beforeLabel !== null ? beforeLabel : entityName(e, e.account_code)}`;
    const b = onAcc(e.before?.active), a = onAcc(e.after?.active);
    const statePart = b !== 'مش محدد' && a !== 'مش محدد' && b !== a ? ` الحالة اتغيّرت من ${b} إلى ${a}.` : '';
    if (beforeLabel !== null && afterLabel !== null && beforeLabel !== afterLabel) return `${head}: الاسم اتغيّر من «${beforeLabel}» إلى «${afterLabel}».${statePart}`;
    if (statePart) return `${head}:${statePart}`;
    return `${head}: اتعدّل.`;
  }
  return 'تغيير في الحسابات';
}
const when = (iso: string) => new Date(iso).toLocaleString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo' });
// عمود «مين» (قرار المنسق 7:26 م): الاسم لو موجود؛ فاعل النظام «النظام»؛ مستخدم بلا اسم (اتمسح أو اتخفى) «مستخدم غير معروف». معرّف خام ممنوع — موجود في audit_log لمن يتبع.
export const actorDisplayName = (e: AuditEvent): string => e.actor_name ?? (e.actor.startsWith('user:') ? 'مستخدم مش معروف' : 'النظام');
export function LedgerAudit({ me }: { me: Me }) {
  if (!canChangePeriodLock(me)) return <p role="alert">الصفحة مش متاحة لحسابك.</p>;
  const [cursors, setCursors] = useState<string[]>([]), after = cursors.length ? cursors[cursors.length - 1]! : null;
  const { resource, reload } = useResource(['ledger-audit', me.user.id, after ?? ''].join(':'), (s) => api<{ events: AuditEvent[]; next_cursor: string | null }>('GET', '/billing/ledger/audit?limit=50' + (after ? '&after=' + encodeURIComponent(after) : ''), undefined, s));
  return <section className="billing-screen">
    <div className="screen-heading"><div><h2>سجل المراجعة</h2><p className="billing-intro">مين غيّر إيه وإمتى: تشغيل وإيقاف مصادر الدفتر، وقفل وفتح الشهر بالسبب، وتعديل الحسابات. للقراءة بس والمالك بس.</p></div></div>
    <section className="billing-panel" aria-label="السجل">
      <Result resource={resource} reload={reload}>{(r) => <>
        {r.events.length === 0 ? <p className="billing-notice" role="status">مفيش تغييرات مسجلة.</p> : <Table label="سجل التغييرات">
          <thead><tr><th scope="col">الوقت (القاهرة)</th><th scope="col">مين</th><th scope="col">إيه اللي حصل</th></tr></thead>
          <tbody>{r.events.map((e) => <tr key={e.id}><td>{when(e.at)}</td><td>{actorDisplayName(e)}</td><td>{describeEvent(e)}</td></tr>)}</tbody>
        </Table>}
        <Pager count={cursors.length} next={r.next_cursor} onBack={() => setCursors(cursors.slice(0, -1))} onNext={(c) => setCursors([...cursors, c])}/>
      </>}</Result>
    </section>
  </section>;
}
