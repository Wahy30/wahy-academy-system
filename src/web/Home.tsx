import { useEffect, useState } from 'react';
import { addDays, cairoToday } from '../shared/time';
import { api, ROLE_LABELS, type Me } from './api';
import { canOpenPage, permissionScope, type Page } from './access';
import { Icon } from './icons';
import { groupIconSrc, PAGE_ICONS, pageLabel } from './Navigation';
import { SECTIONS, visibleItems } from './shell/sections';
import { OwnerDashboard, canSeeOwnerDashboard } from './OwnerDashboard';
import type { PageArgs } from './App';

// الرئيسية: أرقام سريعة من نفس الـ API بنفس صلاحيات الحساب، واختصارات للشغل اليومي.
type Tile = { key: string; label: string; sub: string; page: Page; icon: string; tone?: string; load: (s: AbortSignal) => Promise<number | null> };
const LIMIT = 200;
const rows = (data: unknown, key: string): unknown[] | null => {
  if (!data || typeof data !== 'object') return null;
  const v = (data as Record<string, unknown>)[key];
  return Array.isArray(v) ? v : null;
};
const count = async (path: string, key: string, signal: AbortSignal, keep: (r: Record<string, unknown>) => boolean = () => true) => {
  const list = rows(await api<unknown>('GET', path, undefined, signal), key);
  return list ? list.filter(r => !!r && typeof r === 'object' && keep(r as Record<string, unknown>)).length : null;
};

function tilesFor(me: Me): Tile[] {
  const today = cairoToday(new Date()), all = (p: Parameters<typeof permissionScope>[1]) => permissionScope(me, p) === 'all';
  const t: Tile[] = [];
  if (canOpenPage(me, 'families')) t.push({ key: 'families', label: 'الأسر', sub: 'الأسر المسجلة في نطاقك · أول 100', page: 'families', icon: 'users', load: s => count('/families?limit=100', 'families', s) });
  if (canOpenPage(me, 'trials') && all('trials.read')) t.push({ key: 'trials', label: 'تجارب الأسبوع', sub: 'من النهارده لـ 7 أيام · أول 200', page: 'trials', icon: 'trial', tone: 'gold', load: s => count('/trials?' + new URLSearchParams({ from: today, to: addDays(today, 7), limit: String(LIMIT) }), 'trials', s) });
  if (canOpenPage(me, 'subscriptions')) t.push({ key: 'subs', label: 'اشتراكات نشطة', sub: 'بتشمل اللي بتبدأ قريب · أول 200', page: 'subscriptions', icon: 'sub', tone: 'info', load: s => count('/subscriptions?' + new URLSearchParams({ status: 'active', limit: String(LIMIT) }), 'subscriptions', s) });
  if (canOpenPage(me, 'lessons') && all('subscriptions.read')) t.push({ key: 'lessons', label: 'حصص النهارده', sub: 'بتوقيت القاهرة · أول 200', page: 'lessons', icon: 'lesson', load: s => count('/lessons?' + new URLSearchParams({ from: today, to: addDays(today, 1), limit: String(LIMIT) }), 'lessons', s) });
  if (canOpenPage(me, 'teachers') && all('teachers.read')) t.push({ key: 'teachers', label: 'المدرسين', sub: 'النشطين · أول 500', page: 'teachers', icon: 'teacher', tone: 'gold', load: s => count('/teachers', 'teachers', s, r => r.active === true) });
  if (canOpenPage(me, 'tasks')) t.push({ key: 'tasks', label: 'مهام مفتوحة', sub: 'المفتوحة في نطاقك · أول 30', page: 'tasks', icon: 'task', tone: 'warn', load: s => count('/tasks?status=open&limit=30', 'rows', s) });
  return t;
}
const QUICK: Page[] = ['families', 'trials', 'subscriptions', 'lessons', 'tasks', 'billing', 'issueInvoice', 'reports', 'decisionMetrics', 'payrollOwn', 'account'];

// كروت الأقسام الستة: أيقونة فاتحة 32px جنب اسم القسم، والكارت بيفتح أول صفحة متاحة في القسم.
function SectionCards({ me, onNavigate }: { me: Me; onNavigate: (page: Page) => void }) {
  // كروت الأقسام من تعريف الشل نفسه: الكارت بيفتح لوحة القسم (أول عنصر متاح) مش أول صفحة في قائمة قديمة.
  const sections = SECTIONS.map(s => ({ title: s.label, home: (visibleItems(me, s)[0]?.page ?? s.home) })).filter(s => visibleItems(me, SECTIONS.find(x => x.label === s.title)!).length > 0);
  if (!sections.length) return null;
  return <section className="section-cards" aria-label="أقسام النظام">{sections.map(g => <button type="button" key={g.title} className="section-card" onClick={() => onNavigate(g.home)}>
    <img src={groupIconSrc(g.title, 'light')} alt="" width={32} height={32} aria-hidden="true" />
    <span>{g.title}</span>
  </button>)}</section>;
}

export function Home({ me, onNavigate }: { me: Me; onNavigate: (page: Page, args?: PageArgs) => void }) {
  return <><SectionCards me={me} onNavigate={onNavigate} />{canSeeOwnerDashboard(me) ? <OwnerDashboard me={me} onNavigate={onNavigate} /> : <StaffHome me={me} onNavigate={onNavigate} />}</>;
}
function StaffHome({ me, onNavigate }: { me: Me; onNavigate: (page: Page) => void }) {
  const [tiles] = useState(() => tilesFor(me));
  const [values, setValues] = useState<Record<string, number | null | undefined>>({});
  useEffect(() => {
    const c = new AbortController();
    for (const tile of tiles) tile.load(c.signal).then(v => { if (!c.signal.aborted) setValues(old => ({ ...old, [tile.key]: v })); }, () => { if (!c.signal.aborted) setValues(old => ({ ...old, [tile.key]: null })); });
    return () => c.abort();
  }, [tiles]);
  const date = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  const quick = QUICK.filter(p => canOpenPage(me, p)).slice(0, 8);
  const shown = (v: number | null | undefined, key: string) => v === undefined ? '…' : v === null ? '' : v >= (key === 'tasks' ? 30 : LIMIT) ? `+${v}` : String(v);
  return <div className="home">
    <section className="home-hero">
      <div><h1>أهلًا {me.user.name}</h1><p>{ROLE_LABELS[me.user.role]} · ده ملخص سريع لشغل الأكاديمية النهارده.</p></div>
      <div className="home-date"><strong>{date}</strong><span>بتوقيت القاهرة</span></div>
    </section>
    {tiles.length > 0 && <section className="kpi-grid" aria-label="أرقام سريعة">{tiles.map(t => <button type="button" key={t.key} className="kpi" onClick={() => onNavigate(t.page)}>
      <span className={'kpi-icon ' + (t.tone ?? '')}><Icon name={t.icon} size={22} /></span>
      <span className="kpi-body"><span className="kpi-label">{t.label}</span>{shown(values[t.key], t.key) !== '' && <span className="kpi-value">{shown(values[t.key], t.key)}</span>}<span className="kpi-sub">{t.sub}</span></span>
    </button>)}</section>}
    {quick.length > 0 && <section className="home-section"><h3>اختصارات</h3><div className="quick-grid">{quick.map(p => <button type="button" key={p} className="quick" onClick={() => onNavigate(p)}><Icon name={PAGE_ICONS[p]} />{pageLabel(p)}</button>)}</div></section>}
  </div>;
}
