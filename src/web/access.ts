import { scopeFor, type Permission } from '../contracts/permissions';
import type { Me } from './api';

export const can = (me: Me, permission: Permission): boolean => me.permissions.includes(permission);
export const permissionScope = (me: Me, permission: Permission) => can(me, permission) ? scopeFor(me.user.role, permission) : null;
// UI only: live ledgerAuth additionally verifies an active, non-deleted human actor and a fresh transaction.
// قرار 5 ديسمبر 2026 (فحص QA للمحاسب): البوابة على الصلاحية نفسها مش على اسم الدور — أي دور عنده billing.recordPayment بنطاق all بيفتح الشاشة.
export const ledgerUiGrant = (me: Me): boolean => permissionScope(me,'billing.recordPayment')==='all';
export const expenseUiGrant = ledgerUiGrant;
export const manualAdUiGrant = (me: Me): boolean => ledgerUiGrant(me)&&me.user.role==='owner'&&permissionScope(me,'adSpend.manage')==='all'&&permissionScope(me,'adSpend.read')==='all';
export const PAGES = [
  { key: 'launcher', label: 'الأقسام' },
  { key: 'home', label: 'الرئيسية' }, // القسم اسمه «الداشبورد» — العنصر «الرئيسية» عشان مفيش تكرار (QA جيميناي)
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  { key: 'decisionMetrics', label: 'لوحة القرارات' },
  { key: 'reports', label: 'التقارير' },
  { key: 'families', label: 'الأسر' },
  { key: 'pipeline', label: 'مراحل المبيعات' },
  { key: 'conversations', label: 'المحادثات' },
  { key: 'broadcasts', label: 'الإرسال لشريحة' },
  { key: 'teachers', label: 'المدرسين' },
  { key: 'trials', label: 'التجارب' },
  { key: 'subscriptions', label: 'الاشتراكات' },
  { key: 'lessons', label: 'الحصص' },
  { key: 'progressReports', label: 'تقارير التقدم' },
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  { key: 'tasks', label: 'المهام' },
  { key: 'billing', label: 'فواتير الأسر' },
  { key: 'corrections', label: 'المدينون المتأخرون' },
  { key: 'issueInvoice', label: 'إصدار فاتورة' },
  { key: 'prices', label: 'الباقات والأسعار' },
  { key: 'financeSettings', label: 'إعدادات الحسابات' },
  { key: 'ledgerReports', label: 'تقارير الحسابات وإقفال الشهر' },
  { key: 'exchangeRates', label: 'أسعار الصرف' },
  { key: 'ledgerAccounts', label: 'شجرة الحسابات' },
  { key: 'ledgerTreasury', label: 'الأرصدة والتحويلات' },
  { key: 'fxSettings', label: 'مصدر سعر الصرف' },
  { key: 'ledgerAudit', label: 'سجل المراجعة' },
  { key: 'expenses', label: 'المصروفات والصرف الإعلاني' },
  { key: 'payroll', label: 'مرتبات المدرسين' },
  { key: 'payrollRead', label: 'استحقاقات المدرسين' },
  { key: 'payrollOwn', label: 'مرتباتي' },
  { key: 'users', label: 'المستخدمين' },
  { key: 'systemHealth', label: 'صحة السيستم' },
  { key: 'settings', label: 'الإعدادات' },
  { key: 'imports', label: 'الاستيراد' },
  { key: 'account', label: 'حسابي' },
  { key: 'wip', label: 'قيد التنفيذ' }, // بند في شجرة القسم لسه مش مبني (قرار أحمد 5 ديسمبر) — الصلاحية الفعلية على قراءة القسم صاحب البند في App
] as const;
export type Page = (typeof PAGES)[number]['key'];
export function canOpenPage(me: Me, page: Page): boolean {
  switch (page) {
    case 'home': return true;
    case 'launcher': return true;
    case 'wip': return true; // الحارس الحقيقي في App: قراءة القسم اللي البند تبعه (wipOwner)
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    case 'decisionMetrics': return (me.user.role === 'owner' || me.user.role === 'admin') && permissionScope(me, 'reports.read') === 'all' && permissionScope(me, 'billing.read') === 'all' && permissionScope(me, 'adSpend.read') === 'all';
    case 'reports': return permissionScope(me, 'reports.read') === 'all';
    case 'families': case 'pipeline': return can(me, 'families.read');
    // قرار الإدارة (5 ديسمبر 2026): المحاسب مالوش صلاحية محادثات، فاللينك يختفي عنه بدل ما يفتحله شاشة ممنوعة.
    case 'conversations': return can(me, 'families.read') && me.user.role !== 'accountant';
    case 'broadcasts': return can(me, 'broadcasts.draft');
    case 'progressReports': return can(me, 'progressReports.read');
    case 'teachers': return can(me, 'teachers.read');
    case 'trials': return can(me, 'trials.read');
    case 'subscriptions': return permissionScope(me, 'subscriptions.read') === 'all';
    case 'lessons': { const scope = permissionScope(me, 'subscriptions.read'); return scope === 'all' || scope === 'own'; }
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    case 'tasks': { const scope=permissionScope(me,'tasks.read'); return ((me.user.role==='sales'&&scope==='own')||(['owner','admin','coordinator'].includes(me.user.role)&&scope==='all'))&&permissionScope(me,'families.read')===scope&&permissionScope(me,'teachers.read')==='all'&&permissionScope(me,'subscriptions.read')==='all'; }
    case 'issueInvoice': return (me.user.role==='owner'||me.user.role==='admin')&&permissionScope(me,'billing.read')==='all'&&permissionScope(me,'billing.recordPayment')==='all';
    case 'ledgerAudit':
    case 'ledgerTreasury':
    case 'fxSettings':
    // قرار 5 ديسمبر 2026، تصويت 4-0: دليل الحسابات وأسعار الصرف قراءة للمالك والمحاسب (والإدارة في الأسعار زي ما هي)، والكتابة جوه الشاشة للمالك بس.
    case 'ledgerAccounts': return ['owner','accountant'].includes(me.user.role)&&permissionScope(me,'billing.read')==='all'&&permissionScope(me,'billing.recordPayment')==='all';
    // قرار 5 ديسمبر: المحاسب يقرأ أسعار الصرف، والمالك هو اللي بيكتب. الإدارة وباقي الأدوار مخفيين (والسيرفر بيرفضهم 403).
    case 'exchangeRates': return ['owner','accountant'].includes(me.user.role)&&permissionScope(me,'billing.read')==='all'&&permissionScope(me,'billing.recordPayment')==='all';
    // قرار 5 ديسمبر 2026 (QA المحاسب): إقفال الفترة كان مقفول على اسم الدور — المحاسب عنده billing.periodClose وbilling.read وbilling.recordPayment، فالصفحة تفتح له بالصلاحية. فتح الشهر لسه للمالك جوه الشاشة.
    case 'ledgerReports': return permissionScope(me,'billing.read')==='all'&&permissionScope(me,'billing.recordPayment')==='all';
    case 'financeSettings': return (me.user.role==='owner'||me.user.role==='admin')&&permissionScope(me,'settings.manage')==='all';
    case 'prices': return (me.user.role==='owner'||me.user.role==='admin')&&permissionScope(me,'billing.read')==='all'&&permissionScope(me,'billing.recordPayment')==='all';
    case 'billing': return can(me, 'billing.read') && permissionScope(me, 'billing.read') === 'all';
    case 'corrections': return (me.user.role==='owner'||me.user.role==='admin')&&permissionScope(me,'billing.read')==='all'&&permissionScope(me,'billing.recordPayment')==='all';
    case 'expenses': return expenseUiGrant(me)||manualAdUiGrant(me);
    case 'payroll': return permissionScope(me,'payroll.read')==='all'&&permissionScope(me,'payroll.manage')==='all'&&permissionScope(me,'billing.recordPayment')==='all';
    case 'payrollRead': return permissionScope(me,'payroll.read')==='all'&&!canOpenPage(me,'payroll');
    case 'payrollOwn': return me.user.role==='teacher'&&permissionScope(me,'payroll.read')==='own';
    case 'users': return can(me, 'users.manage');
    case 'systemHealth': return (me.user.role === 'owner' || me.user.role === 'admin') && permissionScope(me, 'system.health') === 'all';
    // Preserve the authenticated-shell entry points; the API still enforces account.self.
    case 'settings': case 'account': return true;
    case 'imports': return can(me, 'imports.manage') && (me.user.role === 'owner' || me.user.role === 'admin');
    default: return false;
  }
}
export const accessKey = (me: Me): string => JSON.stringify([me.user.role, [...me.permissions].sort()]);
