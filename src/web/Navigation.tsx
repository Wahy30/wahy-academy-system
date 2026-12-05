import { PAGES, type Page } from './access';

// تسميات وأيقونات الصفحات — التعريفات نفسها (أي صفحة في أي قسم) مصدرها الوحيد src/web/shell/sections.ts
// (بند 7 من مواصفة أحمد 5 ديسمبر 2026: مصدر مركزي واحد للمنيوهات والصلاحيات، ممنوع تكرار الشجرة).
// القايمة الجانبية القديمة (NAV_GROUPS + مكوّن Navigation) اتشالت: الشريط العلوي هو وسيلة التنقّل الوحيدة.
// أيقونات الأقسام (مجموعة B، قرار المالك): الداكنة على السايدبار الأخضر الغامق، والفاتحة على الكروت الفاتحة. ممنوع أي tint/filter.
export const GROUP_ICONS: Record<string, string> = {
  'الداشبورد': 'dashboard', 'المبيعات والعملاء': 'sales', 'التعليم': 'education', 'الحسابات': 'accounting', 'التقارير': 'reports', 'الإعدادات': 'settings',
};
export const groupIconSrc = (title: string, variant: 'dark' | 'light') => `/nav/${GROUP_ICONS[title] ?? 'dashboard'}-${variant}.png`;
export const PAGE_ICONS: Record<Page, string> = {
  home: 'home',
  launcher: 'home', decisionMetrics: 'pie', reports: 'chart', families: 'users', pipeline: 'funnel', conversations: 'chat', broadcasts: 'send', progressReports: 'report', teachers: 'teacher', trials: 'trial',
  subscriptions: 'sub', lessons: 'lesson', tasks: 'task', billing: 'invoice', corrections: 'undo', issueInvoice: 'plus', prices: 'tag', financeSettings: 'sliders', ledgerReports: 'report', exchangeRates: 'tag', ledgerAccounts: 'sliders', ledgerTreasury: 'invoice', fxSettings: 'tag', ledgerAudit: 'report',
  expenses: 'wallet', payroll: 'cash', payrollRead: 'cash', payrollOwn: 'cash', users: 'userCog', systemHealth: 'pulse', settings: 'gear', imports: 'upload', account: 'user', wip: 'task',
};
export const pageLabel = (page: Page) => PAGES.find(p => p.key === page)?.label ?? '';
