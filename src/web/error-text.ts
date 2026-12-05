// نصوص أخطاء عربية واحدة (قرار أحمد النهائي 4 Dec 2026): مصري بسيط، سبب واحد + خطوة عملية واحدة،
// وصاحب القرار لو المستخدم مش قادر يحل المشكلة بنفسه. كود السبب بيتسجل في اللوج ومبيظهرش للموظف خالص.
import { API_ERROR_REASONS, type ApiErrorReason } from '../contracts/api';
export { REASON_TEXT } from '../shared/reason-text';
import { REASON_TEXT } from '../shared/reason-text';



// أسماء الحقول اللي بتوصل من التحقق المشترك. اللي مش هنا بنسيبه من غير اسم (مفيش كود داخلي على الشاشة).
const FIELD_LABELS: Record<string, string> = {
  name: 'الاسم', label: 'الاسم', reason: 'السبب', title: 'العنوان', note: 'الملاحظة', notes: 'الملاحظات',
  amount: 'المبلغ', currency: 'العملة', period: 'الشهر', date: 'التاريخ', phone: 'رقم التليفون', email: 'البريد الإلكتروني',
  username: 'اسم المستخدم', password: 'كلمة السر', current_password: 'كلمة السر الحالية', code: 'الكود', number: 'الرقم', description: 'الوصف', allocations: 'توزيعات الدفعة',
  // أسماء الحقول اللي بتظهر للموظف فعلًا في الشاشات (قائمة المالك المصححة، 4 Dec 2026)
  account_id: 'الحساب المستلم', duplicate_ack: 'الإقرار', reason_code: 'سبب المرتجع', reason_note: 'الملاحظة',
  requester_user_id: 'مقدم الطلب', status: 'الحالة', posting_date: 'تاريخ الترحيل', source_id: 'رقم السجل', payment_id: 'رقم الدفعة', reference: 'المرجع', active: 'حالة الحساب',
};

const isReason = (v: unknown): v is ApiErrorReason => typeof v === 'string' && (API_ERROR_REASONS as readonly string[]).includes(v);
const fieldLabel = (field: unknown) => typeof field === 'string' ? FIELD_LABELS[field] : undefined;

/** نص واحد للمستخدم: إيه اللي حصل + خطوة عملية واحدة. undefined لو السبب مش معروف. */
export function reasonText(reason: unknown, field?: unknown): string | undefined {
  if (!isReason(reason)) return undefined;
  const name = fieldLabel(field);
  if (name !== undefined) {
    if (reason === 'field_required') return `${name} مطلوب. املأ الخانة المعلّمة وبعدها احفظ.`;
    if (reason === 'field_too_long') return `${name} أطول من المسموح. اختصر النص وبعدها احفظ.`;
    if (reason === 'field_invalid_format') return `صيغة ${name} مش مقبولة. صحّح الخانة المعلّمة وبعدها احفظ.`;
  }
  return REASON_TEXT[reason];
}
