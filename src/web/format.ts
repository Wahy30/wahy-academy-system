// Calendar dates and instants are different; never use the browser's local zone implicitly.
import { CAIRO_TZ, cairoToday, zonedToUtc } from '../shared/time';
export { CAIRO_TZ };
export const todayInCairo = (now = new Date()) => cairoToday(now);
const isInstant = (value: string): boolean => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
/** fallback: ما يتعرض لما القيمة مش موجودة فعلًا (الافتراضي «غير متاح»)؛ قيمة موجودة ما بتتبدلش أبدًا. */
export function formatInstant(value: string | null | undefined, tz = CAIRO_TZ, fallback = 'غير متاح'): string {
  if (!value || !isInstant(value)) return fallback;
  try { return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: tz, dateStyle: 'long', timeStyle: 'short' }).format(new Date(value)); }
  catch { return fallback; }
}
/** نسخة مضغوطة للجداول: يوم وشهر + ساعة، في سطر واحد (طلب الأب 4 Dec: صف الأسر تحت 90px). */
export function formatInstantShort(value: string | null | undefined, tz = CAIRO_TZ, fallback = 'غير متاح'): string {
  if (!value || !isInstant(value)) return fallback;
  try { return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: tz, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(value)); }
  catch { return fallback; }
}
export function formatDate(value: string | null | undefined, fallback = 'غير متاح'): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return fallback;
  const date = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return fallback;
  return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'UTC', dateStyle: 'long' }).format(date);
}
export function cairoDateTimeInput(value: string): string {
  if (!isInstant(value)) return '';
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: CAIRO_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? '';
  return part('year') + '-' + part('month') + '-' + part('day') + 'T' + part('hour') + ':' + part('minute');
}
/** تاريخ القاهرة (YYYY-MM-DD) → لحظة منتصف ليل القاهرة. للتواريخ اللي مش محتاجة ساعة (تاريخ الدفع). */
export function cairoDateToUtc(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  try { return zonedToUtc(value, '00:00', CAIRO_TZ).toISOString(); }
  catch { return null; }
}

export function cairoInputToUtc(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  try { const instant = zonedToUtc(value.slice(0, 10), value.slice(11), CAIRO_TZ).toISOString(); return cairoDateTimeInput(instant) === value ? instant : null; }
  catch { return null; }
}

/** اسم المنطقة الزمنية بالعربي (قرار الأب ٥:٣٦ م): القاهرة باسمها، وأي منطقة تانية «توقيت الأسرة» — مفيش معرف إنجليزي على الشاشة. */
export const zoneText = (tz: string | null | undefined): string => !tz ? 'غير محدد' : tz === CAIRO_TZ ? 'توقيت القاهرة' : 'توقيت الأسرة';

/** نص ساعة «HH:MM» (24 ساعة) بيتعرض 12 ساعة بـ ص/م — تحليل نصي بس، مفيش تحويل لحظة ولا توقيت متصفح (رِلي المنسق 2:32 م: التجارب والحصص 12 ساعة). نص مش مفهوم بيرجع زي ما هو. */
export function clock12Text(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(hhmm.trim());
  if (!m) return hhmm;
  const h = Number(m[1]);
  if (h > 23) return hhmm;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m[2]} ${h < 12 ? 'ص' : 'م'}`;
}

/** شهر محاسبي «YYYY-MM» بيتعرض بالاسم — تحليل نصي مثبت على UTC، مفيش تحويل لحظة (مقترح دوت لسجل التغييرات). */
export function periodMonthText(period: string, fallback = 'غير متاح'): string {
  if (!/^\d{4}-\d{2}$/.test(period)) return fallback;
  const d = new Date(period + '-01T00:00:00.000Z');
  if (!Number.isFinite(d.getTime())) return fallback;
  try { return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'UTC', year: 'numeric', month: 'long' }).format(d); }
  catch { return fallback; }
}

export { invoicesText, overdueInvoicesText } from '../shared/arabic';
