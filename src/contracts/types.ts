// أنواع مشتركة لكل الوحدات (CLAUDE.md §٦ و§٧). المفاتيح هنا ثابتة؛ الأسماء المعروضة من settings.

/** ULID (Crockford base32، 26 حرف) — `src/shared/ulid.ts`. */
export type Ulid = string;
/** ISO-8601 بتوقيت UTC، مثلًا 2026-11-24T22:00:00.000Z. المواعيد اللي بتحصل مرة واحدة بتتخزن كده. */
export type IsoDateTime = string;
/** تاريخ من غير وقت YYYY-MM-DD. «اليوم» دايمًا بتوقيت Africa/Cairo (CLAUDE.md §٥ و§١٢). */
export type IsoDate = string;
/** وقت محلي 'HH:MM' للمواعيد المتكررة — دايمًا معاه منطقة زمنية IANA. */
export type LocalTime = string;
/** منطقة زمنية IANA مثل America/New_York أو Africa/Cairo. */
export type IanaTimeZone = string;

/** العملات المدعومة (exchange_rates جاهز لعملات تانية — مرحلة ٤). */
export const CURRENCIES = ['USD', 'EGP'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** الفلوس integer بالسنت/القرش — ممنوع float (CLAUDE.md §٦). */
export interface Money {
  amountMinor: number;
  currency: Currency;
}

/** الأدوار الستة (CLAUDE.md §١١). */
// المحاسب دور أساسي (قرار أحمد 5 ديسمبر): بيتخزن في users.role_key، والعمود القديم role بيفضل 'coordinator'
// لأن قيد users.role ما بيسمحش بيه (فشل مغلق لو أي قراءة فاتت من غير تحديث).
export const ROLES = ['owner', 'admin', 'accountant', 'marketing', 'sales', 'coordinator', 'teacher'] as const;
export type Role = (typeof ROLES)[number];

/** مفاتيح المراحل الثابتة (CLAUDE.md §٧). ممنوع منطق على الاسم العربي. */
export const STAGE_KEYS = [
  'new_conversation',
  'qualified',
  'trial_booked',
  'trial_attended',
  'offer_sent',
  'subscribed_unpaid',
  'paid',
  'active',
  'lost',
  'disqualified',
] as const;
export type StageKey = (typeof STAGE_KEYS)[number];

/** نطاق المهمة (CLAUDE.md §٦ tasks). */
export const TASK_SCOPES = ['family', 'teacher', 'system'] as const;
export type TaskScope = (typeof TASK_SCOPES)[number];

/** أنواع المهام (CLAUDE.md §٦ tasks). */
export const TASK_TYPE_KEYS = [
  'next_step',
  'followup',
  'escalation',
  'rebook_trial',
  'renewal',
  'early_warning_absence',
  'early_warning_overdue',
  'early_warning_reschedules',
  'satisfaction_call',
  'referral_reward',
  'referral_ask',
  'group_link_timeout',
  'progress_report_fill',
  'progress_report_send',
  'teacher_near_capacity',
  'system_alert',
  // مهمة ٦ (قرار نقطة ٢): تذكير التجربة (الـ dedupe بيفرّق ٢٤ ساعة من ساعة) + عرض نفس اليوم بعد الحضور.
  'trial_reminder',
  'trial_offer',
  // مهمة ٧ (مراجعة PR #8): حصة متولدة اتخطت بسبب تضارب (M-03) + إعادة توزيع طلاب مدرس اتعلق طوارئ (M-06).
  'lesson_conflict',
  'teacher_reassign',
  'pause_hold_warning',
] as const;
export type TaskTypeKey = (typeof TASK_TYPE_KEYS)[number];

/** الأعمدة الموحدة لأي جدول (CLAUDE.md §٦). */
export interface BaseRow {
  id: Ulid;
  created_at: IsoDateTime;
  created_by: string | null;
  updated_at: IsoDateTime;
  deleted_at: IsoDateTime | null;
}

/**
 * مين عمل الحركة. بيتسجل في audit_log.actor وevents.emitted_by.
 * user:<id> · service:<api_token id> · handler:<module>.<handler> · job:<type> · cron:<name>
 */
export type ActorRef =
  | `user:${string}`
  | `service:${string}`
  | `handler:${string}`
  | `job:${string}`
  | `cron:${string}`;
