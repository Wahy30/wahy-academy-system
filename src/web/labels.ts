import { api, HttpError } from './api';
import { clearResourceCache } from './resource-cache';
export type LabelCatalog = 'stages' | 'sources' | 'qualification_questions' | 'objections' | 'child_levels' | 'child_goals' | 'lost_reasons' | 'disqualify_reasons' | 'teacher_subjects' | 'teacher_languages' | 'teacher_genders' | 'teacher_suspend_reasons' | 'trial_statuses' | 'packages' | 'subscription_statuses' | 'lesson_statuses' | 'changed_by_parties' | 'stop_reasons';
export interface Label { key: string; label: string; default_label: string; customized: boolean }
const LABEL_TTL_MS = 60_000;
const labelCache = new Map<string, { at: number; p: Promise<Label[]> }>();
/** بعد تعديل تسمية (الإعدادات) أو تغيير المستخدم ← الكاش يتفضى. */
export function clearLabelCache() { labelCache.clear(); clearResourceCache(); }
/** نفس الكتالوج في أكتر من شاشة/كارت بيتطلب مرة واحدة كل دقيقة (الرد مشترك والطلب نفسه مش بيتلغي بإلغاء حد منهم). */
export function loadLabels(catalog: LabelCatalog, signal?: AbortSignal): Promise<Label[]> {
  // الكاش في البناء الحقيقي بس؛ الاختبارات بتستخدم باكند وهمي مختلف لكل حالة.
  if (import.meta.env.MODE !== 'production') return fetchLabelsAbortable(catalog, signal);
  const hit = labelCache.get(catalog), now = Date.now();
  let entry = hit && now - hit.at < LABEL_TTL_MS ? hit : undefined;
  if (!entry) {
    const p = fetchLabelsBatched(catalog);
    entry = { at: now, p };
    labelCache.set(catalog, entry);
    p.catch(() => { if (labelCache.get(catalog) === entry) labelCache.delete(catalog); }); // الفشل مش بيتخزن
  }
  const shared = entry.p;
  if (!signal) return shared;
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise<Label[]>((res, rej) => {
    const onAbort = () => rej(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    shared.then(v => { signal.removeEventListener('abort', onAbort); res(v); }, e => { signal.removeEventListener('abort', onAbort); rej(e); });
  });
}
async function fetchLabelsAbortable(catalog: LabelCatalog, signal?: AbortSignal): Promise<Label[]> { return fetchLabels(catalog, signal); }
function parseLabels(raw: unknown): Label[] {
  const labels = raw as Label[];
  if (!Array.isArray(labels) || labels.some(l => !l || typeof l.key !== 'string' || typeof l.label !== 'string' || !l.label.trim() || typeof l.default_label !== 'string' || typeof l.customized !== 'boolean') || new Set(labels.map(l => l.key)).size !== labels.length) throw new HttpError(500, 'internal');
  return labels;
}
async function fetchLabels(catalog: LabelCatalog, signal?: AbortSignal): Promise<Label[]> {
  const result = await api<{ labels: unknown }>('GET', '/settings/labels/' + encodeURIComponent(catalog), undefined, signal);
  return parseLabels(result.labels);
}
// أداء: الشاشة بتطلب كذا كتالوج في نفس اللحظة (الأسر بتطلب 6). الطلبات اللي في نفس الدورة بتتجمع في طلب واحد.
const batchQueue = new Map<LabelCatalog, { res: (v: Label[]) => void; rej: (e: unknown) => void }[]>();
let batchTimer: ReturnType<typeof setTimeout> | undefined;
function fetchLabelsBatched(catalog: LabelCatalog): Promise<Label[]> {
  return new Promise((res, rej) => {
    const waiters = batchQueue.get(catalog) ?? [];
    waiters.push({ res, rej });
    batchQueue.set(catalog, waiters);
    batchTimer ??= setTimeout(flushBatch, 0);
  });
}
async function flushBatch() {
  const jobs = [...batchQueue.entries()];
  batchQueue.clear(); batchTimer = undefined;
  if (jobs.length === 0) return;
  const settle = (name: LabelCatalog, f: (w: { res: (v: Label[]) => void; rej: (e: unknown) => void }) => void) => jobs.find(([n]) => n === name)![1].forEach(f);
  if (jobs.length === 1) {
    const [name] = jobs[0]!;
    try { const v = await fetchLabels(name); settle(name, w => w.res(v)); } catch (e) { settle(name, w => w.rej(e)); }
    return;
  }
  try {
    const result = await api<{ catalogs: Record<string, unknown> }>('GET', '/settings/labels?catalogs=' + jobs.map(([n]) => encodeURIComponent(n)).join(','));
    for (const [name, waiters] of jobs) {
      try { const v = parseLabels(result.catalogs?.[name]); waiters.forEach(w => w.res(v)); } catch (e) { waiters.forEach(w => w.rej(e)); }
    }
  } catch (e) { for (const [, waiters] of jobs) waiters.forEach(w => w.rej(e)); }
}
export function labelFor(labels: readonly Label[], key: string | null | undefined): string {
  return labels.find(l => l.key === key)?.label ?? 'غير محدد';
}

// م216: قيم آلية ومفاتيح خام ممنوع تظهر للمستخدم. المجموعة المعروفة بتتترجم، وأي قيمة تانية تظهر بس لو عربية فعلًا، غير كده عبارة عامة.
const AUTOMATION_STEPS: Record<string, string> = { welcome_message: 'رسالة ترحيب' };
const BLOCKED_STEP_KEYS = new Set(['constructor', 'prototype', '__proto__']);
export function nextStepLabel(v: string | null | undefined): string {
  if (!v) return '';
  if (Object.hasOwn(AUTOMATION_STEPS, v)) return AUTOMATION_STEPS[v];
  if (BLOCKED_STEP_KEYS.has(v)) return 'خطوة تلقائية';
  return /[_0-9]/.test(v) && /^[a-z][a-z0-9_]*$/.test(v) ? 'خطوة تلقائية' : v;
}
export function languageLabel(v: string | null | undefined): string {
  if (v === 'ar') return 'عربي';
  if (v === 'en') return 'إنجليزي';
  return 'لغة أخرى';
}

/** UI copy shared by shell toolbars and their registered list screens. */
export const controlPanelLabels = {
  region: 'شريط التحكم',
  breadcrumbs: 'مسار التنقل',
  filterMenu: 'الفلاتر والتجميع',
  filters: 'فلاتر',
  grouping: 'تجميع حسب',
  noGrouping: 'بدون تجميع',
  activeFilters: 'الفلاتر النشطة',
  removeFilter: (label: string) => `حذف فلتر ${label}`,
  search: 'بحث',
  view: 'طريقة العرض',
  rows: 'صفوف',
  cards: 'بطاقات',
  pagination: 'التنقل بين الصفحات',
  rangeWithTotal: (from: number, to: number, total: number) => `${from}-${to} من ${total}`,
  // كلمة الوصل بين النطاق والإجمالي — عنصر مستقل عشان ترتيب العربي مايتقلبش
  rangeSeparator: 'من',
  noResults: 'مفيش نتائج',
  previous: 'الصفحة السابقة',
  next: 'الصفحة التالية',
  firstPage: 'دي أول صفحة.',
  lastPage: 'مفيش صفحة تالية.',
  exportVisible: 'تصدير الصفحة الظاهرة CSV',
  exportEmpty: 'مفيش صفوف ظاهرة للتصدير بالفلاتر الحالية.',
  refresh: 'تحديث',
  refreshList: 'تحديث القائمة',
  invoiceSearch: 'بحث برقم الفاتورة',
  invoicePlaceholder: 'ابحث برقم الفاتورة…',
  recordPayment: 'تسجيل دفعة',
  requestPayment: 'طلب تسجيل دفعة',
  settlementStatus: 'حالة السداد',
  currency: 'العملة',
  returnToDraft: 'إرجاع لمسودة',
  invoiceFilters: { '': 'الكل', open: 'غير مسددة', partial: 'مسددة جزئيًا', paid: 'مسددة', draft: 'مسودات', void: 'ملغاة', review: 'مراجعة مطلوبة' },
} as const;
