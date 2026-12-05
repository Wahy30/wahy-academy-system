// عنوان الهاش هو مصدر الحقيقة للصفحة الحالية: الريفرش بيرجع لنفس الشاشة (طلب أحمد 1)،
// وBack/Forward بيتنقلوا جوه التطبيق بدل ما يخرجوا منه أو يوصلوا لشاشة الدخول (طلب أحمد 3).
import { PAGES, type Page } from './access';

export type PageArgs = { tab?: string; status?: string; basis?: string; draft?: string };
export type RouteState = { page: Page; familyId?: string; args: PageArgs };
const KNOWN = new Set<string>(PAGES.map((p) => p.key));
/** روابط قديمة/خارجية بتوصل بصفحة مش موجودة بالاسم ده ← الصفحة الصح (QA 5 ديسمبر: /invoices → #/billing). */
const ALIASES: Record<string, string> = { invoices: 'billing', payments: 'billing' };

/** صفحة غير معروفة أو هاش فاضي ← null (الشل بيرجع للرئيسية). مفيش أي redirect خارجي: الهاش same-origin بالطبيعة. */
export function parseHash(hash: string): RouteState | null {
  const h = hash.replace(/^#\/?/, '');
  if (!h) return null;
  const [pathPart, queryPart] = h.split('?');
  const segs = (pathPart ?? '').split('/').filter(Boolean);
  const page = ALIASES[segs[0] ?? ''] ?? segs[0] ?? '';
  if (!KNOWN.has(page)) return null;
  const args: PageArgs = {};
  const q = new URLSearchParams(queryPart ?? '');
  const tab = q.get('tab'), status = q.get('status');
  if (tab) args.tab = tab;
  if (status) args.status = status;
  if (q.get('basis') === 'first_conversation') args.basis = 'first_conversation';
  const draft = q.get('draft'); if (draft) args.draft = draft; // مسودة محددة في شاشة الإصدار (Gemini 121)
  let familyId: string | undefined;
  if (segs[1]) { try { familyId = decodeURIComponent(segs[1]); } catch { return null; } } // هاش مكسور الترميز (رابط اتقصّ في شات مثلًا) ← null مش URIError وشاشة بيضا (مراجعة UX: H2)
  return { page: page as Page, ...(familyId ? { familyId } : {}), args };
}

export function toHash(route: RouteState): string {
  let h = '#/' + route.page;
  if (route.familyId) h += '/' + encodeURIComponent(route.familyId);
  const q = new URLSearchParams();
  if (route.args.tab) q.set('tab', route.args.tab);
  if (route.args.status) q.set('status', route.args.status);
  if (route.args.basis) q.set('basis', route.args.basis);
  if (route.args.draft) q.set('draft', route.args.draft);
  const s = q.toString();
  return s ? h + '?' + s : h;
}
