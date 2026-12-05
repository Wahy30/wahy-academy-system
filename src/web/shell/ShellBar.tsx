import { useEffect, useRef, useState } from 'react';
import { ROLE_LABELS, type Me } from '../api';
import type { Page } from '../access';
import type { PageArgs } from '../hash-route';
import { Icon } from '../icons';
import { SECTIONS, itemMatches, itemPages, sectionForRoute, sectionSettings, visibleItems, type MenuItem } from './sections';
import { pageLabel } from '../Navigation';

// الشريط العلوي المشترك (مواصفة أحمد 5 ديسمبر 2026، تصميم أودو بمنطق React — مفيش كود أودو):
// ديسكتوب: زر «الأقسام» ثابت + اسم القسم + منيوهات القسم الحالي بس (منيو ليها صب بتفتح منسدلة
// مستوى واحد، منيو من غير صب رابط مباشر) + اللي مابيلحقش بيلمّه تحت «المزيد» + ترس إعدادات القسم + قائمة المستخدم.
// موبايل 390: صف واحد — [الأقسام] + اسم القسم + [قائمة القسم]؛ الزر بيفتح لوحة واحدة فيها
// مجموعات القسم قابلة للتوسيع. ممنوع سكرول أفقي جوّه الشريط.
const secKey = (item: MenuItem) => (item.page ?? item.wip ?? item.label) + ':' + (item.args?.tab ?? '');
// موضع المنسدلة بالبكسل: .shell-menu عليه overflow-x:auto فبيقُص أي منسدلة absolute جوّاه، فبنتحسبها fixed
const menuPos = (el: HTMLElement) => {
  const r = el.getBoundingClientRect();
  const w = Math.min(240, Math.max(0, window.innerWidth - 16));
  return { top: Math.round(r.bottom + 6), left: Math.round(Math.max(8, Math.min(r.left, window.innerWidth - w - 8))) };
};

export function ShellBar({ me, page, args, familyId, onNavigate, onOpenWip, onLogout }: { me: Me; page: Page; args: PageArgs; familyId?: string; onNavigate: (p: Page, a?: PageArgs) => void; onOpenWip: (slug: string) => void; onLogout: () => void }) {
  const section = sectionForRoute(page, args, familyId);
  const items = visibleItems(me, section);
  const settings = sectionSettings(me, section);
  const [user, setUser] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  // موضع المنسدلة بالبكسل (fixed): .shell-menu عليه overflow-x:auto فبيقُص أي منسدلة absolute جوّاه
  const [menuAt, setMenuAt] = useState<{ top: number; left: number } | null>(null);
  // الزر اللي فتح المنسدلة أو اللوحة: Escape بيرجّع الفوكس عليه (بند 1 في مراجعة Gemini 5 ديسمبر)
  const opener = useRef<HTMLElement | null>(null);
  const placeMenu = (el: HTMLElement) => { opener.current = el; setMenuAt(menuPos(el)); };
  const [panel, setPanel] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const argsKey = JSON.stringify(args);
  useEffect(() => { setUser(false); setOpenMenu(null); setPanel(false); }, [page, argsKey]); // التنقل بيقفل القوايم واللوحة
  useEffect(() => {
    if (!user && !openMenu && !panel) return;
    const off = (e: MouseEvent) => { if (!bar.current?.contains(e.target as Node)) { setUser(false); setOpenMenu(null); setPanel(false); } };
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, [user, openMenu, panel]);
  // بند 1 (مراجعة Gemini): مفيش أي طريقة تقفل القوايم بلوحة المفاتيح — Escape بيقفل المفتوح ويرجّع الفوكس على الزر اللي فتحه.
  const anyOpen = user || openMenu !== null || panel;
  useEffect(() => {
    if (!anyOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const target = opener.current;
      setUser(false); setOpenMenu(null); setPanel(false);
      if (target && document.contains(target)) target.focus();
      opener.current = null;
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [anyOpen]);
  // بند 3 (مراجعة Gemini): المنسدلة fixed وموضعها كان بيتحسب مرة واحدة لحظة الفتح، فأي resize بيسيبها بره الشاشة.
  // بنعيد الحساب من نفس الزر على resize وأي سكرول، ولو الزر خرج من الشاشة أو اتشال بنقفل القائمة.
  useEffect(() => {
    if (openMenu === null) return;
    const reposition = () => {
      const el = opener.current;
      if (!el || !document.contains(el)) { setOpenMenu(null); return; }
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.bottom < 0 || r.top > window.innerHeight) { setOpenMenu(null); return; }
      setMenuAt(menuPos(el));
    };
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => { window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true); };
  }, [openMenu]);
  const go = (item: MenuItem) => {
    setUser(false); setOpenMenu(null); setPanel(false);
    if (item.page) onNavigate(item.page, item.args);
    else if (item.wip) onOpenWip(item.wip);
  };
  // ارتفاع الشريط الفعلي: الـsticky تحته (شريط التحكم ورأس الجدول) لازم يتبع الارتفاع الجديد لو الشريط لفّ سطر.
  useEffect(() => {
    const el = bar.current; if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--shell-bar-h', el.offsetHeight + 'px'));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  const [isSmall, setIsSmall] = useState(() => typeof window !== 'undefined'
    && (typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 900px)').matches : window.innerWidth < 900));
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 900px)');
    const on = () => setIsSmall(mq.matches);
    on(); mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  // «المزيد» (بند 1): اللي مابيلحقش في الشريط بيلمّه تحت منسدلة واحدة. fit = عدد المنيوهات الظاهرة.
  const [fit, setFit] = useState(items.length);
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => { setFit(items.length); }, [section.key, items.length]);
  useEffect(() => {
    if (isSmall || typeof window === 'undefined') return;
    const on = () => setFit(items.length);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, [items.length, isSmall]);
  useEffect(() => {
    if (isSmall) return;
    const el = navRef.current;
    if (el && el.scrollWidth > el.clientWidth + 1 && fit > 0) setFit(fit - 1); // بيتقلص منيو منيو لحد ما الزحمة تتفك
  });
  const profile = <div className="shell-user">
    <button type="button" className="shell-user-btn" aria-haspopup="menu" aria-expanded={user} onClick={(e) => { opener.current = e.currentTarget; setUser(o => !o); setOpenMenu(null); setPanel(false); }}>
      <span className="avatar" aria-hidden="true">{me.user.name.trim().charAt(0)}</span>
      <span className="who">{me.user.name}<small>{ROLE_LABELS[me.user.role]}</small></span>
    </button>
    <div className="shell-drop shell-user-menu" role="menu" hidden={!user}>
      <button type="button" role="menuitem" onClick={() => { setUser(false); onNavigate('account'); }}>الملف الشخصي</button>
      <button type="button" role="menuitem" onClick={() => { setUser(false); onNavigate('settings'); }}>إعداداتي</button>
      <button type="button" role="menuitem" className="danger" onClick={() => { setUser(false); onLogout(); }}>تسجيل الخروج</button>
    </div>
  </div>;
  // زر «الأقسام» الثابت: بيرجّع لصفحة الأقسام (#/launcher) من أي شاشة — مش بيفتح آخر صفحة ولا قائمة
  const sectionsButton = <button type="button" className="shell-home" aria-label="الأقسام" title="الأقسام" onClick={() => { setOpenMenu(null); setPanel(false); onNavigate('launcher'); }}>
    <Icon name="home" size={19} /><span className="shell-home-label">الأقسام</span>
  </button>;
  // صفحة الأقسام (طلب أحمد): شريط رفيع بلون البراند، مفيش منيو ولا اسم قسم، البروفايل بس على اليمين
  if (page === 'launcher') return <header className="shell-bar launcher-bar" ref={bar}>
    <div className="shell-trailing">{profile}</div>
  </header>;
  const matches = (item: MenuItem) => itemMatches(item, page, args, familyId);
  const topItem = (item: MenuItem) => {
    const active = matches(item);
    if (item.page || item.wip) return <button type="button" key={secKey(item)} className={active ? 'active' : ''} aria-current={active ? 'page' : undefined} onClick={() => go(item)}>{item.label}</button>;
    return <div className="shell-more" key={secKey(item)}>
      <button type="button" className={active ? 'active' : ''} aria-haspopup="menu" aria-expanded={openMenu === secKey(item)} onClick={(e) => { placeMenu(e.currentTarget); setOpenMenu(o => o === secKey(item) ? null : secKey(item)); }}>{item.label}<span aria-hidden="true"> ▾</span></button>
      <div className="shell-drop shell-drop-fixed" role="menu" hidden={openMenu !== secKey(item)} style={menuAt ? { top: menuAt.top, left: menuAt.left } : undefined}>
        {(item.children ?? []).map(child => <button type="button" role="menuitem" key={secKey(child)} className={matches(child) ? 'active' : ''} onClick={() => go(child)}>{child.label}</button>)}
      </div>
    </div>;
  };
  // منيوهات القسم الحالي بس (بند 1): بند من غير صب = رابط مباشر، بند ليه صب = منسدلة مستوى واحد،
  // والزيادة عن عرض الشريط بتتلمّ تحت «المزيد» — المجموعة فيها بتعرض ولادها مباشرة (مفيش مستويين متداخلين)
  const shown = isSmall ? items : items.slice(0, fit);
  const extra = isSmall ? [] : items.slice(fit);
  const moreKey = '__more';
  const desktopNav = <nav className="shell-menu" ref={navRef} aria-label={'قائمة ' + section.label}>
    {shown.map(topItem)}
    {extra.length > 0 && <div className="shell-more" key={moreKey}>
      <button type="button" className={extra.some(matches) ? 'active' : ''} aria-haspopup="menu" aria-expanded={openMenu === moreKey} onClick={(e) => { placeMenu(e.currentTarget); setOpenMenu(o => o === moreKey ? null : moreKey); }}>المزيد<span aria-hidden="true"> ▾</span></button>
      <div className="shell-drop shell-drop-fixed" role="menu" hidden={openMenu !== moreKey} style={menuAt ? { top: menuAt.top, left: menuAt.left } : undefined}>
        {extra.map(item => (item.page || item.wip)
          ? <button type="button" role="menuitem" key={secKey(item)} className={matches(item) ? 'active' : ''} onClick={() => go(item)}>{item.label}</button>
          : <div className="shell-drop-group" key={secKey(item)} role="group" aria-label={item.label}>
              <span className="shell-drop-title">{item.label}</span>
              {(item.children ?? []).map(child => <button type="button" role="menuitem" key={secKey(child)} className={matches(child) ? 'active' : ''} onClick={() => go(child)}>{child.label}</button>)}
            </div>)}
      </div>
    </div>}
  </nav>;
  // موبايل: لوحة واحدة فيها مجموعات القسم قابلة للتوسيع (بند 2) — details/summary أصلية بلا حالة إضافية
  const mobilePanel = <div className="shell-panel" role="dialog" aria-label={'قائمة ' + section.label} hidden={!panel}>
    {items.map(item => (item.page || item.wip)
      ? <button type="button" key={secKey(item)} className={matches(item) ? 'active' : ''} onClick={() => go(item)}>{item.label}</button>
      : <details className="shell-mgroup" key={secKey(item)} open={matches(item)}>
          <summary>{item.label}</summary>
          {(item.children ?? []).map(child => <button type="button" key={secKey(child)} className={matches(child) ? 'active' : ''} onClick={() => go(child)}>{child.label}</button>)}
        </details>)}
  </div>;
  // كل صفحات النظام في مكان واحد مخفي بصريًا: التنقّل المباشر (وشاشات المساعدة واختبارات التنقّل) بيلاقي أي صفحة
  // من غير ما يلف على الأقسام. مكرر الصفحة+التاب بيتعرض مرة واحدة (لوحة البيانات وفواتير العملاء نفس الشاشة).
  const seen = new Set<string>();
  const allPages = SECTIONS.flatMap(sec => visibleItems(me, sec)).flatMap(itemPages).filter(item => {
    const k = (item.page ?? '') + ':' + (item.args?.tab ?? '');
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return <header className="shell-bar" ref={bar}>
    {sectionsButton}
    <span className="shell-section-name">{section.label}</span>
    {isSmall
      ? <button type="button" className="shell-panel-toggle" aria-haspopup="dialog" aria-expanded={panel} onClick={(e) => { opener.current = e.currentTarget; setPanel(o => !o); setOpenMenu(null); setUser(false); }}>القائمة<span aria-hidden="true"> ▾</span></button>
      : desktopNav}
    <nav className="shell-all-pages" aria-hidden="true">
      {allPages.map(item => item.page && <button type="button" key={secKey(item)} onClick={() => go(item)}>{pageLabel(item.page)}</button>)}
    </nav>
    <div className="shell-trailing">
      {settings && <button type="button" className="shell-settings" onClick={() => go(settings)} aria-label={settings.label} title={settings.label}><Icon name="gear" size={18} /></button>}
      {profile}
    </div>
    {isSmall && mobilePanel}
  </header>;
}
