import { REASON_TEXT } from '../../shared/reason-text';
// مفاتيح وحدة subscriptions — ثابتة في الكود، والأسماء المعروضة من settings (labels.<catalog>.<key>).
// ممنوع منطق على الاسم العربي. مفتاح جديد = سطر هنا ويتراجع.

/** مدد الحصة المسموحة (CLAUDE.md §6 packages). */
export const LESSON_MINUTES = [30, 45, 60] as const;
export const LESSONS_PER_WEEK = [1, 2, 3, 4, 5] as const;

/**
 * كل الباقات اللي في الـ DB = seed الـ migration 0016 (المدة × عدد الحصص في الأسبوع). المفتاح `m<دقايق>_w<حصص>`.
 * قرار المالك (نوفمبر 2026): 12 بس بتتباع (× 2،3،4،5 في الأسبوع). باقات الحصة الواحدة اتقفلت (active=0 — migration 0017)
 * ومفاتيحها محجوزة. مدة/عدد حصص باقة موجودة ممنوع يتغير (trigger) — باقة جديدة = migration جديدة + سطر هنا.
 * التفعيل/التعطيل من الشاشة في مهمة 9 (subscriptions الكاتب الوحيد لـ packages).
 */
export const PACKAGE_KEYS = LESSON_MINUTES.flatMap((m) => LESSONS_PER_WEEK.map((w) => `m${m}_w${w}`));
export const SOLD_LESSONS_PER_WEEK = [2, 3, 4, 5] as const;
export const ACTIVE_PACKAGE_KEYS = LESSON_MINUTES.flatMap((m) => SOLD_LESSONS_PER_WEEK.map((w) => `m${m}_w${w}`));
export const PACKAGE_LABELS: Record<string, string> = Object.fromEntries(
  LESSON_MINUTES.flatMap((m) => LESSONS_PER_WEEK.map((w) => [`m${m}_w${w}`, `${m} دقيقة × ${w} في الأسبوع`])),
);

export const SUBSCRIPTION_STATUS_KEYS = ['active', 'paused', 'stopped'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUS_KEYS)[number];
export const SUBSCRIPTION_STATUS_LABELS: Record<SubscriptionStatus, string> = { active: 'نشط', paused: 'موقوف مؤقتًا', stopped: 'وقف' };

export const LESSON_STATUS_KEYS = ['scheduled', 'held', 'student_absent', 'teacher_absent', 'cancelled', 'rescheduled'] as const;
export type LessonStatus = (typeof LESSON_STATUS_KEYS)[number];
export const LESSON_STATUS_LABELS: Record<LessonStatus, string> = {
  scheduled: 'مجدولة', held: 'اتعملت', student_absent: 'الطالب غاب', teacher_absent: 'المدرس غاب', cancelled: 'اتلغت', rescheduled: 'اتأجلت',
};
/** حالات بتشغل وقت المدرس/الطفل. الملغية والمتأجلة بتسيب الوقت فاضي. */
export const BUSY_LESSON_STATUSES: readonly LessonStatus[] = ['scheduled', 'held', 'student_absent', 'teacher_absent'];

export const CHANGED_BY_PARTY_KEYS = ['family', 'teacher', 'academy'] as const;
export type ChangedByParty = (typeof CHANGED_BY_PARTY_KEYS)[number];
export const CHANGED_BY_PARTY_LABELS: Record<ChangedByParty, string> = { family: 'الأسرة', teacher: 'المدرس', academy: 'الأكاديمية' };

/**
 * أسباب التوقف (قرار المالك نوفمبر 2026 — 11 سبب). المفتاح ثابت، والاسم بيتعدل من settings. ممنوع تغيير اسم مفتاح
 * أو مسحه بعد ما اتستخدم (سطر قديم في التقارير) — سبب جديد = مفتاح جديد. السفر/الإجازات = إيقاف مؤقت مش وقف
 * (أسرة من غير تاريخ رجوع = وقف بالسبب المناسب).
 * L-04: الـ 8 مفاتيح القديمة (0016) عمرها ما اتطبقت على production ← اتشالت من غير mapping (مفيش تخمين).
 * `changed` مفتاح نظام: الاشتراك اتقفل لأنه اتغير بسطر جديد — مبيتقبلش من الإيقاف اليدوي، وتقارير التوقف بتستبعده.
 * `erased` مفتاح نظام (M-13): الاشتراك اتقفل لأن الكارت اتخفى (طلب مسح بيانات) — بيسيب ساعات المدرس، ومش churn عميل:
 * التقرير بيحطه في بند لوحده (`erased_hours`) برّا الخسارة والـ churn وأسباب التوقف.
 */
export const STOP_REASON_KEYS = [
  'financial_circumstances', 'price_too_high', 'school_busy', 'schedule_not_suitable', 'teacher_not_satisfied', 'no_visible_progress',
  'lost_enthusiasm', 'weak_parent_communication', 'technical_problems', 'moved_to_other_academy', 'other', 'changed', 'erased',
] as const;
export type StopReason = (typeof STOP_REASON_KEYS)[number];
export const SYSTEM_STOP_REASON: StopReason = 'changed';
export const ERASED_STOP_REASON: StopReason = 'erased';
/** مفاتيح النظام — مبتتقبلش من الإيقاف اليدوي. */
export const SYSTEM_STOP_REASONS: readonly StopReason[] = [SYSTEM_STOP_REASON, ERASED_STOP_REASON];
export const STOP_REASON_LABELS: Record<StopReason, string> = {
  financial_circumstances: 'ظروف مادية', price_too_high: 'السعر غالي', school_busy: 'ضغط المدرسة', schedule_not_suitable: 'المواعيد مش مناسبة',
  teacher_not_satisfied: 'مش راضيين عن المدرس', no_visible_progress: 'مفيش تقدم واضح', lost_enthusiasm: 'الطفل فقد الحماس',
  weak_parent_communication: 'ضعف التواصل مع ولي الأمر', technical_problems: 'مشاكل تقنية', moved_to_other_academy: 'راح لأكاديمية تانية',
  other: 'أخرى', changed: 'اتغير (اشتراك جديد)', erased: 'اتقفل بطلب مسح البيانات',
};

/** ملاحظة اختيارية على الإيقاف/الإيقاف المؤقت/حل التضارب — نص حر شخصي (privacy.ts)، بحد أقصى. */
export const NOTE_MAX = 500;
// E-7: نفس نص القاموس بالظبط — التحذير الفوري أثناء الكتابة لازم يقول الخطوة زي رسالة السيرفر.
export const PHONE_NOTE_MESSAGE = REASON_TEXT.phone_in_note;
/** رقم تليفون في ملاحظة: 8 أرقام متتالية أو أكتر بعد شيل المسافات والشرطات والنقط والأقواس و+، بأرقام لاتينية أو عربية هندية أو فارسية. التواريخ بصيغة YYYY-MM-DD مستثناة. الأسماء مش بتتكشف. */
export function hasPhoneLike(v: string): boolean {
  const latin = v.replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06F0));
  return /\d{8,}/.test(latin.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ').replace(/[\s\-.()+\u200f\u200e]/g, ''));
}

/** رابط الحصة (0091): https بس، host حقيقي، من غير user:pass ولا مسافات، أقصاه 500 حرف. مشترك بين السيرفر والواجهة. */
export const JOIN_URL_MAX = 500;
export function validJoinUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length < 12 || v.length > JOIN_URL_MAX || /\s/.test(v) || !v.startsWith('https://')) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password && u.hostname.includes('.') && !u.hostname.endsWith('.');
  } catch { return false; }
}

/** سبب تخطي حد ساعات المدرس (L-02): مفاتيح ثابتة بس — مفيش نص حر في audit. */
export const CAPACITY_OVERRIDE_KEYS = ['owner_approved', 'temporary_coverage', 'makeup_period', 'other'] as const;
export type CapacityOverrideKey = (typeof CAPACITY_OVERRIDE_KEYS)[number];
export const CAPACITY_OVERRIDE_LABELS: Record<CapacityOverrideKey, string> = {
  owner_approved: 'استثناء بموافقة المالك', temporary_coverage: 'تغطية مؤقتة', makeup_period: 'فترة تعويض حصص', other: 'أخرى',
};

/** تضارب التوليد (M-03). */
// M-07: teacher_unavailable = الميعاد بقى برّا إتاحة المدرس (مثلًا بعد تغيير توقيت صيفي في سنة جاية).
export const CONFLICT_REASON_KEYS = ['teacher_busy', 'child_busy', 'both_busy', 'teacher_unavailable'] as const;
export type ConflictReason = (typeof CONFLICT_REASON_KEYS)[number];
export const CONFLICT_RESOLVE_ACTIONS = ['makeup', 'regenerate', 'dismiss'] as const;
export type ConflictResolveAction = (typeof CONFLICT_RESOLVE_ACTIONS)[number];

/** توليد الحصص لقدام (CLAUDE.md §6 lessons: أسبوعين) — من settings. */
export const LESSON_HORIZON_DAYS_SETTING = 'subscriptions.lesson_horizon_days';
export const LESSON_HORIZON_DAYS_DEFAULT = 14;
/** تنبيه حد ساعات المدرس: نسبة من max_weekly_minutes (CLAUDE.md §6 — الافتراضي 90%). */
export const CAPACITY_WARN_PERCENT_SETTING = 'teachers.capacity_warn_percent';
export const CAPACITY_WARN_PERCENT_DEFAULT = 90;

/** عدد الاشتراكات في دفعة توليد الحصص (حد الـ CPU — CLAUDE.md §5). */
export const GENERATE_BATCH = 10;
export const GENERATE_JOB = 'subscriptions.generateLessons';
export const LIST_LIMIT_MAX = 200;
