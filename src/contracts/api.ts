// عقد الـ API (CLAUDE.md §٤ قواعد التوسع ٣ و§١١ الدخول).
// قرار المالك: الـ API على نفس دومين الواجهة (same-origin /api) — مفيش CORS خالص.
import type { Role, Ulid } from './types';
import type { Permission, Scope } from './permissions';

/** كل الـ routes تحت البادئة دي. */
export const API_PREFIX = '/api';

/**
 * كوكي الجلسة. `__Host-` بيجبر Secure + Path=/ + من غير Domain (مربوط بنفس الأصل بالظبط).
 * الجلسة نفسها (user_sessions، الانتهاء، rate limit، 2FA) — مهمة ٢.
 */
export const SESSION_COOKIE = {
  name: '__Host-wahy_session',
  httpOnly: true,
  secure: true,
  sameSite: 'Lax',
  path: '/',
} as const;

/** الأدوات الخارجية (respond.io وغيره) بـ `Authorization: Bearer <api_token>` — مش كوكي. */
export const SERVICE_TOKEN_SCHEME = 'Bearer';

/** مين بيكلم الـ API. */
export type Principal =
  | { kind: 'user'; userId: Ulid; role: Role }
  | { kind: 'service'; tokenId: Ulid; scopes: Permission[] };

/** اللي الـ RBAC middleware بيحطه في الـ context لكل طلب مسموح. */
export interface Authorization {
  principal: Principal;
  permission: Permission;
  scope: Scope;
}

/** شكل أي خطأ من الـ API. */
export const API_ERROR_CODES = [
  'unauthorized', // 401 — مفيش دخول
  'forbidden', // 403 — الدور مش مسموحله
  'csrf', // 403 — طلب كتابة من أصل تاني
  'not_found', // 404
  'validation', // 400
  'conflict', // 409
  'rate_limited', // 429
  'internal', // 500
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/** أسباب منظمة للخطأ عشان الواجهة تقدر تقول السبب وخطوة الإصلاح بالعربي بدل نص إنجليزي حر. */
export const API_ERROR_REASONS = [
  // 409 — تعارض
  'period_locked', 'period_changed', 'period_needs_reconciliation', 'period_has_draft_journals',
  'record_changed', 'duplicate_record', 'insufficient_balance', 'amount_exceeds_due', 'allocation_total_mismatch', 'allocation_exceeds_payment', 'paid_at_format', 'paid_at_future', 'refund_feature_disabled', 'refund_approval_unavailable', 'payment_already_allocated', 'refund_needs_credit_note', 'refund_credit_unavailable', 'ledger_source_switched_off', 'posting_date_invalid', 'invalid_state', 'price_missing', 'teacher_unavailable', 'family_disqualified', 'child_booking_conflict', 'report_already_sent', 'last_owner', 'paylink_state', 'totp_state', 'backup_state',
  // 403 — صلاحية واعتماد مزدوج
  'not_permitted', 'maker_checker', 'recorder_cannot_reverse',
  // 401/409/429 — رابط دخول بوابة الأهل (كل سبب برسالته، مش «الرابط منتهي» لكل حاجة)
  'link_invalid', 'link_expired', 'link_used', 'link_superseded', 'too_many_attempts',
  // 400 — تحقق
  'field_required', 'field_too_long', 'field_invalid_format', 'currency_mismatch', 'field_unknown', 'too_many_matches', 'phone_in_note', 'payment_not_found', 'wrong_password',
  // 500 — خطأ غير متوقع
  'unexpected',
] as const;
export type ApiErrorReason = (typeof API_ERROR_REASONS)[number];

export interface ApiErrorBody {
  error: { code: ApiErrorCode; message: string; reason?: ApiErrorReason; field?: string };
}

export const API_ERROR_STATUS: Record<ApiErrorCode, 400 | 401 | 403 | 404 | 409 | 429 | 500> = {
  unauthorized: 401,
  forbidden: 403,
  csrf: 403,
  not_found: 404,
  validation: 400,
  conflict: 409,
  rate_limited: 429,
  internal: 500,
};

/** ترميه من أي handler والـ app بيحوله للشكل الموحد. */
export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string = code,
    /** سبب منظم بتفهمه الواجهة (اختياري؛ الرسالة النصية للسجلات والتصحيح بس). */
    readonly reasonCode?: ApiErrorReason,
    /** اسم الحقل اللي فشل التحقق (لرسائل 400). */
    readonly field?: string,
  ) {
    super(message);
    // كل خطأ داخلي بيحمل سبب «غير متوقع» تلقائيًا، فالواجهة تعرض النص الخامس بدل الرسالة العامة.
    this.reasonCode = reasonCode ?? (code === 'internal' ? 'unexpected' : undefined);
  }
}
