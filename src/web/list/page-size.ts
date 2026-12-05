import { controlPanelLabels } from '../labels';

// حجم الصفحة في القوائم: رقم واحد لكل شاشة، ومن مكان واحد.
// مواصفة أودو 14 (§5): أودو نفسه مبيقدمش إعداد «عدد السجلات في الصفحة» للمستخدم — الحجم سمة ثابتة على الشاشة (80 هناك).
// عندنا 25 على الموبايل عشان الصف يفضل مقروء، و80 على الديسكتوب. اللي بيقرأ الرقم ده لازم يكون هو اللي بيبنيه
// في طلب الـAPI وهو اللي بيرسم بيه الندّافة — وإلا الشاشة بتعرض «1-25» و«1-80» في نفس الوقت.
export const LIST_PAGE_SIZE_DESKTOP = 80;
export const LIST_PAGE_SIZE_MOBILE = 25;
export const LIST_MOBILE_MAX_WIDTH = 640;

export function listPageSize(): number {
  const w = typeof window === 'undefined' ? 0 : window.innerWidth;
  return w > 0 && w <= LIST_MOBILE_MAX_WIDTH ? LIST_PAGE_SIZE_MOBILE : LIST_PAGE_SIZE_DESKTOP;
}

/** «من-إلى من الإجمالي» — لو الإجمالي مش متاح بعد بنعرض المدى بس بدل علامة استفهام. */
export function pageRange(from: number, to: number, total?: number): string {
  return total === undefined ? `${from}-${to}` : controlPanelLabels.rangeWithTotal(from, to, total);
}
