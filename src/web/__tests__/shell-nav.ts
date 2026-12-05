// تنقّل الاختبارات في الشل المشترك: القائمة الأفقية بتعرض صفحات القسم الحالي بس،
// فالاختبار بيروح للرئيسية ويختار القسم ثم الصفحة — نفس مسار المستخدم الحقيقي.
import { SECTIONS } from '../shell/sections';

type Act = (cb: () => void | Promise<void>) => Promise<void>;
const buttons = (host: HTMLElement) => Array.from(host.querySelectorAll<HTMLButtonElement>('button'));
export const buttonByText = (host: HTMLElement, label: string) => buttons(host).find(b => b.textContent === label);
// زر القائمة لازم يكون في القائمة الظاهرة (nav.shell-menu) — التنقّل عبر قائمة مخفية بصريًا مش مسار مستخدم
const reachable = (b: HTMLButtonElement) => !b.closest('[aria-hidden="true"]') && !b.closest('[hidden]') && getComputedStyle(b).display !== 'none' && getComputedStyle(b).visibility !== 'hidden';
export const menuButton = (host: HTMLElement, label: string) => buttons(host).find(b => b.textContent === label && reachable(b));

/** فتح صفحة القسم برابط مباشر (نفس مسار الروابط العميقة اللي بتشتغل بعد الدخول). */
async function goHash(page: string, act: Act) {
  await act(() => { window.location.hash = '#/' + page; window.dispatchEvent(new HashChangeEvent('hashchange')); });
}

/** يرجّع زر القائمة للصفحة لو الدور بيشوفها، من غير ما يفتحها. */
/** كارت القسم في صفحة الأقسام (روابط <a> مش أزرار) — مسار المستخدم الحقيقي من اللانشر. */
const launcherLink = (host: HTMLElement, label: string) => Array.from(host.querySelectorAll<HTMLAnchorElement>('a.launcher-link')).find(a => a.textContent === label);

/** ديسكتوب: بنود القسم جوه دروداون القسم — بنفتح قسم قسم لحد ما البند يظهر (نفس مسار المستخدم). */
async function openSectionDropdowns(host: HTMLElement, label: string, act: Act) {
  for (const toggle of buttons(host).filter(b => b.getAttribute('aria-haspopup') === 'menu' && !b.closest('[aria-hidden="true"]'))) {
    if (toggle.getAttribute('aria-expanded') === 'true') continue;
    await act(() => { toggle.click(); });
    const opened = menuButton(host, label);
    if (opened) return opened;
  }
  return undefined;
}

export async function menuItem(host: HTMLElement, label: string, act: Act, page?: string) {
  const direct = menuButton(host, label);
  if (direct) return direct;
  const fromDropdown = await openSectionDropdowns(host, label, act);
  if (fromDropdown) return fromDropdown;
  // من صفحة الأقسام: بنضغط كارت القسم زي المستخدم
  const card0 = launcherLink(host, label);
  if (card0) return card0 as unknown as HTMLButtonElement;
  // البند ممكن يكون منيو رئيسية أو ولد جوه منسدلة (شجرة sections.ts فيها مستويين)
  const section = SECTIONS.find(s => s.items.some(i => (i.label === label && (!page || i.page === page)) || (i.children ?? []).some(c => c.label === label && (!page || c.page === page))));
  if (!section) return undefined;
  // مفيش طريق مباشر: نفتح صفحة القسم بالرابط ثم ناخد العنصر من قائمتها الظاهرة
  await goHash(section.home, act);
  const item = menuButton(host, label) ?? await openSectionDropdowns(host, label, act);
  if (item) return item;
  const home = host.querySelector<HTMLButtonElement>('button[aria-label="الرئيسية"]');
  if (home) await act(() => home.click());
  const card = buttonByText(host, section.label);
  if (card) await act(() => card.click());
  return menuButton(host, label);
}

/** يفتح الصفحة من قائمة القسم بتاعها. */
export async function openPage(host: HTMLElement, label: string, act: Act) {
  const item = await menuItem(host, label, act);
  if (item) await act(() => item.click());
  return item;
}
