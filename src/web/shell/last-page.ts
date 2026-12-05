import { canOpenPage, PAGES, type Page } from '../access';
import type { Me } from '../api';
import type { PageArgs, RouteState } from '../hash-route';
import { itemPages, sectionForRoute, visibleItems, type Section, type SectionKey } from './sections';

// آخر صفحة لكل قسم، لكل مستخدم (بند 4 من مواصفة أحمد 5 ديسمبر 2026):
// لما المستخدم يختار قسم من صفحة الأقسام يفتح آخر صفحة صالحة له فيه،
// ولو المسار بطل شغال أو الصلاحية اتشالت يرجع لصفحة القسم الافتراضية.
// التخزين محلي (localStorage) بمفتاح فيه معرّف المستخدم — مستخدمين على نفس الجهاز مابيتخلطوش.
const KNOWN = new Set<string>(PAGES.map(p => p.key));
const key = (userId: string, section: SectionKey) => 'wahy:lastPage:' + userId + ':' + section;

type Stored = { page: Page; args?: PageArgs };

/** بتتنده على كل تنقّل ناجح — صفحة الأقسام نفسها مش «صفحة قسم» فمابتتسجلش.
 *  بنخزّن الصفحة والفلاتر (tab/status) بس من غير familyId: «آخر صفحة» تعني الشاشة، مش سجل بعينه. */
export function rememberPage(userId: string, route: RouteState): void {
  if (route.page === 'launcher') return;
  const section = sectionForRoute(route.page, route.args, route.familyId); // familyId بيحمل slug بند «قيد التنفيذ» في مسار #/wip/<slug>
  const stored: Stored = { page: route.page, args: route.args ?? {} };
  try { localStorage.setItem(key(userId, section.key), JSON.stringify(stored)); } catch { /* تخزين ممتلئ أو مقفول — آخر صفحة رفاهية مش شرط */ }
}

function readLast(userId: string, section: Section): Stored | null {
  try {
    const raw = localStorage.getItem(key(userId, section.key));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Stored>;
    if (!parsed.page || !KNOWN.has(parsed.page)) return null; // مسار بطل شغال (اتسمّى أو اتشال)
    return { page: parsed.page as Page, args: parsed.args ?? {} };
  } catch { return null; }
}

/** هل المسار المخزّن لسه داخل القسم ومسموح للحساب ده؟ */
function usable(me: Me, section: Section, stored: Stored): boolean {
  if (!canOpenPage(me, stored.page)) return false; // الصلاحية اتشالت
  const inSection = section.items.some(i => itemPages(i).some(l => l.page === stored.page)) || section.settings?.page === stored.page;
  return inSection;
}

/** الصفحة اللي يفتح عليها القسم من صفحة الأقسام: آخر صفحة صالحة، وإلا الافتراضية، وإلا أول بند مسموح. */
export function resolveSectionTarget(me: Me, userId: string, section: Section): RouteState {
  const stored = readLast(userId, section);
  if (stored && usable(me, section, stored)) return { page: stored.page, args: stored.args ?? {} };
  if (canOpenPage(me, section.home)) return { page: section.home, args: {} };
  const first = visibleItems(me, section).flatMap(itemPages)[0];
  if (first?.page) return { page: first.page, args: first.args ?? {} };
  return { page: section.home, args: {} }; // مفيش ولا صفحة مسموحة — الحارس في App بيعرض رسالة «مش متاحة»
}
