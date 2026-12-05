// الصلاحيات (CLAUDE.md §١١). مصدر واحد: مصفوفة الأدوار دي.
// القاعدة: كل route عليه permission، والـ middleware بيرفض أي route من غيرها وقت التسجيل.
// الـ scope بيوصل للـ service وهو اللي بيفلتر في الـ query نفسه (مش إخفاء في الواجهة).
import type { Role } from './types';

export const PERMISSIONS = [
  // العملاء والمحادثات
  'families.read',
  'families.write',
  'families.phones.read',
  // مهمة ٣: الإدارة بس (المالك + الإدارة) — دمج كارتين، إخفاء الهوية (طلب مسح بيانات)، اعتماد مكافأة الترشيح
  'families.merge',
  'families.anonymize',
  'referrals.approveReward',
  // المدرسين (مهمة ٥): الملف والإتاحة. الأجور تحت payroll.*
  'teachers.read',
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  'teachers.hours.read',
  'teachers.write', // الملف وربط الحساب والتفعيل — الإدارة بس
  'teachers.availability.write', // الإتاحة: المدرس لنفسه (own)، التنسيق (all)
  // التجارب
  'trials.read',
  'trials.write',
  'trials.report',
  // الاشتراكات والجداول والحضور
  'subscriptions.read',
  'subscriptions.write',
  'subscriptions.attendance',
  'subscriptions.aggregate',
  // تقرير التقدم الشهري
  'progressReports.read',
  'progressReports.write',
  'progressReports.review',
  // موافقات آراء الأهالي
  'consents.read',
  'consents.record',
  // الإرسال لشريحة
  'broadcasts.draft',
  'broadcasts.approve',
  // فواتير الأسر
  'billing.read',
  'billing.recordPayment',
  // الخيار أ (قرار أحمد، 1:06 ص): إلغاء/إرجاع فاتورة صادرة صلاحية صريحة — المالك والإدارة بس، ومفيش إلغاء مباشر للصادرة.
  'billing.voidInvoice',
  // قرار أحمد (رِلي المنسق 1:40 ص): ملاحظات داخلية على الفاتورة، وقراءة القيد — صلاحيتان مستقلتان.
  // الموظف اللي بيكتب ملاحظات مش لازم يمسك فلوس، وقراءة القيد مش لازم تكون معاها صلاحية تسجيل دفع.
  'billing.notes',
  // الشاتر الموحد (5 ديسمبر): قراءة الخط الزمني وكتابة رسالة/ملاحظة. الصلاحية دي بتفتح الراوت بس —
  // والـ service بيشترط صلاحية المجال نفسه (billing.read/billing.notes… إلخ) لكل نوع كيان، فمفيش توسيع.
  'chatter.read',
  'chatter.post',
  // مراجعة الفواتير (أحمد 5 ديسمبر، المجموعة 2): علامة «تمت المراجعة» — مستقلة عن أي صلاحية فلوس تتحرك.
  'billing.review',
  // إقفال الفترات (أحمد 5 ديسمبر): إعادة الفتح تفضل للمالك فقط بسبب إلزامي، والصلاحية دي للإقفال.
  'billing.periodClose',
  'billing.readLedger',
  'billing.revenueAggregate',
  // أجور المدرسين والمصاريف
  'payroll.read',
  'payroll.manage',
  // الصرف الإعلاني
  'adSpend.read',
  'adSpend.manage',
  // لوحة الأرقام وتقرير المالك
  'reports.read',
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  'tasks.read', // Q17 pilot read matrix.
  'tasks.write', // Q17 team-delegated: owner/admin only through FULL.
  // الأسعار والخصومات والإعدادات
  'settings.manage',
  'imports.manage', // Task 8a: owner/admin only.
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  'imports.oldChats.manage', // Owner-only historical archive upload/review/convert.
  // تصدير البيانات
  'export.full',
  'export.aggregate',
  // المستخدمين والصلاحيات
  'users.manage',
  // تشغيل السيستم (صحة السيستم، الأحداث الفاشلة، الـ jobs)
  'system.health',
  // حسابي (مهمة ٢): بياناتي، الخروج، تغيير كلمة السر، قراءة الأسماء المعروضة — لكل مستخدم داخل
  'account.self',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/**
 * route عام من غير دخول. مسموح على GET بس، ومبيكتبش في D1 (التسجيل بيرفض غير كده).
 * لازم يتكتب صراحة — route من غير permission خالص بيترفض.
 */
export const PUBLIC = 'public' as const;

/**
 * route عام بيكتب (تسجيل الدخول، 2FA، webhooks): أي method، بس لازم `guard` في الـ RouteDef
 * والـ guard ده ليه تنفيذ فعلي متسجل في وحدة (وإلا التسجيل بيرفض). الـ guard بيشتغل قبل الـ handler.
 */
export const PUBLIC_GUARDED = 'public_guarded' as const;
export type RoutePermission = Permission | typeof PUBLIC | typeof PUBLIC_GUARDED;

export function isPermission(x: unknown): x is Permission {
  return typeof x === 'string' && (PERMISSIONS as readonly string[]).includes(x);
}

/**
 * نطاق الصلاحية — الـ service بيترجمه لشرط في الـ query:
 * - all: كل الصفوف
 * - own: صفوفه بس (المبيعات ← assignee_id = :me · المدرس ← teacher_id = :me)
 * - team: أرقام الفريق (المبيعات في لوحة الأرقام)
 * - active_only: الساري بس (التسويق في موافقات الآراء ← withdrawn_at IS NULL)
 */
export type Scope = 'all' | 'own' | 'team' | 'active_only';

type Grants = Partial<Record<Permission, Scope>>;

const FULL: Grants = Object.fromEntries(PERMISSIONS.map((p) => [p, 'all'])) as Grants;

/** مصفوفة CLAUDE.md §١١ حرفيًا. أي خانة «—» = مفيش grant. */
export const ROLE_GRANTS: Record<Role, Grants> = {
  owner: FULL,
  admin: (() => {
    const g: Grants = { ...FULL };
    delete g['users.manage']; // المستخدمين والصلاحيات: المالك بس
    delete g['adSpend.manage']; // الصرف الإعلاني: الإدارة قراءة
    delete g['imports.oldChats.manage']; // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    return g;
  })(),
  // المصفوفة النهائية لدور المحاسب (قرار أحمد 5 ديسمبر، تصويت 2/2): قراءة كل المالية + تسجيل وتسوية المدفوعات
  // + إلغاء المسودات + الإشعارات الدائنة والمرتجعات + القيود اليدوية + إقفال الفترات.
  // قرار 5 ديسمبر 2026، تصويت 4-0 (شات جي بي تي، جيميناي، كودكس، دوت): القراءة مسموحة للمحاسب — يقرأ دليل الحسابات (الكود والاسم والنوع والحالة)
  // وأسعار الصرف وتاريخ السعر المرتبط بالقيد. الكتابة والإعدادات للمالك بس.
  // ممنوع: إعادة فتح فترة، تعديل/إعداد دليل الحسابات (إضافة/تعديل/إيقاف حساب، الحسابات الافتراضية، قواعد الترحيل)،
  // تعديل أسعار العملات وإعادة الترقيم، إلغاء فاتورة مرحّلة، وحذف/تعديل قيد مرحّل.
  accountant: {
    'account.self': 'all',
    'families.read': 'all',
    'billing.read': 'all',
    'billing.readLedger': 'all',
    'billing.revenueAggregate': 'all',
    'billing.notes': 'all',
    'billing.review': 'all',
    'billing.recordPayment': 'all',
    'billing.periodClose': 'all',
    'chatter.read': 'all',
    'chatter.post': 'all',
    'payroll.read': 'all',
    'adSpend.read': 'all',
    'reports.read': 'all',
  },
  marketing: {
    'account.self': 'all',
    'families.read': 'all',
    'trials.read': 'all',
    'subscriptions.aggregate': 'all',
    'consents.read': 'active_only',
    'broadcasts.draft': 'all',
    'billing.revenueAggregate': 'all',
    'adSpend.read': 'all', // الصرف الإعلاني قراءة بس للتسويق (افتراضي تصميم قابل للعكس بانتظار تأكيد المالك)
    'reports.read': 'all',
    'export.aggregate': 'all',
  },
  sales: {
    'account.self': 'all',
    'families.read': 'own',
    'families.write': 'own',
    'families.phones.read': 'own',
    // مهمة ٥: المبيعات بتحجز التجارب من إتاحة المدرسين (مهمة ٦) — قراءة بس.
    'teachers.read': 'all',
    'trials.read': 'all',
    // قرار المالك (مهمة ١): تجارب كل العملاء دلوقتي. TODO(لما ييجي موظفين مبيعات جداد): 'own' (D-SCOPE: لسه مقترح، المالك ماشافهوش).
    'trials.write': 'all',
    'subscriptions.read': 'all',
    'progressReports.read': 'all',
    'progressReports.review': 'all',
    'consents.read': 'all',
    'consents.record': 'all',
    'broadcasts.draft': 'all',
    // decided by Ahmed's delegation (1:13 AM) with ChatGPT/engineer agreement; owners have NOT seen it
    'billing.recordPayment': 'own',
    'adSpend.read': 'all',
    'reports.read': 'team',
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    'tasks.read': 'own',
  },
  coordinator: {
    'account.self': 'all',
    'families.read': 'all',
    'families.phones.read': 'all',
    // مهمة ٥ (قرار المالك): التنسيق بيجدول ← يعدّل الإتاحة. الملف والحساب والأجور للإدارة بس.
    'teachers.read': 'all',
    'teachers.hours.read': 'all',
    'teachers.availability.write': 'all',
    'trials.read': 'all',
    'trials.write': 'all',
    'subscriptions.read': 'all',
    'subscriptions.write': 'all',
    'subscriptions.attendance': 'all',
    'subscriptions.aggregate': 'all',
    'progressReports.read': 'all',
    'progressReports.review': 'all',
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    'tasks.read': 'all', // Operational family/teacher rows only; enforced by Tasks SQL.
  },
  teacher: {
    'account.self': 'all',
    // TODO(§١٤ س١٣): المدرس يشوف رقم ولي الأمر؟ لحد الإجابة: لأ (مفيش families.phones.read).
    // مهمة ٥ (قرار المالك): المدرس بيشوف ملفه بس (teachers.user_id = :me) ويعدّل إتاحته هو بس.
    'teachers.read': 'own',
    'teachers.hours.read': 'own',
    'teachers.availability.write': 'own',
    'trials.read': 'own',
    'trials.report': 'own',
    'subscriptions.read': 'own',
    'subscriptions.attendance': 'own',
    'progressReports.read': 'own',
    'progressReports.write': 'own', // ميقدرش يبعت للأهل مباشرة (مفيش progressReports.review)
    'payroll.read': 'own',
  },
};

/** النطاق الممنوح للدور، أو null لو ممنوع. */
export function scopeFor(role: Role, permission: Permission): Scope | null {
  return ROLE_GRANTS[role][permission] ?? null;
}
