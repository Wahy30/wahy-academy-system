import { createContext, Fragment, lazy, Suspense, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { canOpenPage, type Page } from '../access';
import type { Me } from '../api';
import type { PageArgs } from '../hash-route';
import { pageLabel } from '../Navigation';
import { DisabledReason, reasonAttrs } from '../disabled-reason';
import { sectionForRoute, wipOwner } from './sections';
import { pageRange } from '../list/page-size';
import { controlPanelLabels as text } from '../labels';
const OdooControlPanel = lazy(() => import('../ControlPanel'));

// «شريط التحكم» — مكوّن واحد في الكور: المسار + صف الأزرار + البحث + فلاتر/تجميع حسب/المفضلة + الندّافة.
// كل قسم بيعلن محتواه فقط؛ مفيش قسم بيكتب نسخة من الشريط عنده.
export type Crumb = { label: string; page?: Page; args?: PageArgs };
export type PagerInfo = { from: number; to: number; total?: number; /** شرح الفرق بين عدد الصفوف والإجمالي (مثال: مسودات فوق القائمة) */ note?: string; canPrev: boolean; canNext: boolean; onPrev: () => void; onNext: () => void; prevReason?: string | null; nextReason?: string | null };
export type ViewMode = 'rows' | 'cards';
/** شريحة فلتر نشط: بتظهر في الشريط باسم الفلتر وقيمته، و× بيشيل الفلتر ده بس (مش كل الفلاتر). */
export type Facet = { id: string; label: string; value?: string; onRemove: () => void };
/** تصدير CSV: بيصدّر الصفوف الظاهرة بعد الفلاتر، ومفيش تصدير من غير سبب واضح لو مش متاح. */
export type ExportInfo = { label?: string; onExport: () => void; reason?: string | null };
export type PanelConfig = {
  variant?: 'odoo';
  onFocusResults?: () => void;
  record?: Crumb;
  actions?: ReactNode;
  search?: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; numeric?: boolean };
  filters?: ReactNode;
  grouping?: { value: string; options: { value: string; label: string }[]; onChange: (v: string) => void };
  facets?: Facet[];
  export?: ExportInfo;
  pager?: PagerInfo;
  view?: { mode: ViewMode; onChange: (m: ViewMode) => void };
};

type Store = { set: (c: PanelConfig | null) => void };
const PanelCtx = createContext<Store | null>(null);

/** الصفحة بتعلن شريط التحكم بتاعها من غير ما ترسمه. المفتاح بيوصف الحالة اللي الشريط بيعرضها. */
export function useToolbar(cfg: PanelConfig, key: string) {
  const store = useContext(PanelCtx);
  const ref = useRef(cfg);
  ref.current = cfg;
  useEffect(() => { store?.set(ref.current); return () => store?.set(null); }, [store, key]);
}

export function PanelHost({ page, args, familyId, onNavigate, me, children }: { page: Page; args: PageArgs; familyId?: string; onNavigate: (p: Page, a?: PageArgs) => void; me?: Me; children: ReactNode }) {
  const route = page + ':' + JSON.stringify(args);
  const [registration, setRegistration] = useState<{ route: string; cfg: PanelConfig | null }>();
  const store = useMemo<Store>(() => ({ set: cfg => setRegistration({ route, cfg }) }), [route]);
  const cfg = registration?.route === route ? registration.cfg : null;
  // ارتفاع شريط التحكم الثابت: رأس الجدول الثابت والـscroll-padding بيقفوا تحته بالظبط (بيتغير لو الشريط لفّ سطر).
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const el = panel; if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--cp-h', el.offsetHeight + 'px'));
    ro.observe(el); return () => ro.disconnect();
  }, [panel]);
  // صفحة الأقسام: مفيش شريط تحكم، بس الـbreadcrumb بيفضل موجود في كل الصفحات (بند 5 من مواصفة 5 ديسمبر)
  // وعلى اللانشر بيبقى «الأقسام» بس.
  if (page === 'launcher') return <PanelCtx.Provider value={store}>
    <section className="control-panel control-panel-crumbs-only" ref={setPanel}>
      <nav className="cp-crumbs" aria-label={text.breadcrumbs}><span className="topbar-title" aria-current="page"><strong>الأقسام</strong></span></nav>
    </section>
    {children}
  </PanelCtx.Provider>;
  return <PanelCtx.Provider value={store}>
    <ControlPanel innerRef={setPanel} page={page} args={args} familyId={familyId} cfg={cfg} onNavigate={onNavigate} me={me} />
    {children}
  </PanelCtx.Provider>;
}

// «من-إلى من الإجمالي»؛ لو الـAPI لسه ما بيرجّعش الإجمالي بنعرض «من-إلى» بس بدل علامة استفهام.
const range = (p: PagerInfo) => pageRange(p.from, p.to, p.total);

export function ControlPanel({ page, args, familyId, cfg, onNavigate, innerRef, me }: { page: Page; args: PageArgs; familyId?: string; cfg: PanelConfig | null; onNavigate: (p: Page, a?: PageArgs) => void; innerRef?: Ref<HTMLElement>; me?: Me }) {
  const section = sectionForRoute(page, args, familyId);
  // صفحة «قيد التنفيذ» عنوانها اسم البند من الشجرة (مش «قيد التنفيذ» العام) — الباقي عنوان الصفحة
  const currentLabel = page === 'wip' ? (wipOwner(familyId)?.item.label ?? pageLabel(page)) : pageLabel(page);
  // المسار بيعرض بس الصفحات اللي الحساب ده يقدر يفتحها (طلب مراجعة 4 ديسمبر) — مفيش لينك بيوصل لصفحة غير مصرح بها
  const allowed = (p?: Page) => !me || !p || canOpenPage(me, p);
  const crumbs: Crumb[] = [
    ...(allowed(section.home) ? [{ label: section.label, page: section.home }] : []),
    { label: currentLabel, page, args },
    ...(cfg?.record ? [cfg.record] : []),
  ];
  const breadcrumbs = <nav className="cp-crumbs" aria-label={text.breadcrumbs}>
        {crumbs.map((c, i) => i === crumbs.length - 1
          ? <span className="topbar-title" key={'c' + i} aria-current="page"><strong>{c.label}</strong></span>
          : <Fragment key={'c' + i}><button type="button" className="cp-crumb" onClick={() => c.page && onNavigate(c.page, c.args)}>{c.label}</button><span className="cp-sep" aria-hidden="true">›</span></Fragment>)}
      </nav>;
  if (cfg?.variant === 'odoo') return <Suspense fallback={null}>
    <OdooControlPanel cfg={cfg} breadcrumbs={breadcrumbs} innerRef={innerRef} />
  </Suspense>;
  return <section className="control-panel" aria-label="شريط التحكم" ref={innerRef}>
    <div className="cp-top">
      {breadcrumbs}
      {cfg?.search
        ? <label className="cp-search"><span className="cp-search-label">{cfg.search.label}</span><input type="search" value={cfg.search.value} placeholder={cfg.search.placeholder} inputMode={cfg.search.numeric ? 'numeric' : undefined} onChange={e => cfg.search!.onChange(e.target.value)} /></label>
        : <span className="cp-search-empty" aria-hidden="true" />}
    </div>
    {cfg?.facets && cfg.facets.length > 0 && <div className="cp-facets" aria-label="الفلاتر النشطة">
      {cfg.facets.map(f => <span className="cp-facet" key={f.id}>
        <span className="cp-facet-label">{f.label}</span>
        {f.value && <span className="cp-facet-value">{f.value}</span>}
        <button type="button" className="cp-facet-x" aria-label={'حذف فلتر ' + f.label} onClick={f.onRemove}>×</button>
      </span>)}
    </div>}
    <div className="cp-bottom">
      {cfg?.actions && <div className="cp-actions">{cfg.actions}</div>}
      <div className="cp-controls">
        {cfg?.filters && <details className="cp-pop"><summary>فلاتر</summary><div className="cp-pop-body">{cfg.filters}</div></details>}
        {cfg?.grouping && <label className="cp-grouping"><span>تجميع حسب</span><select value={cfg.grouping.value} onChange={e => cfg.grouping!.onChange(e.target.value)}>{cfg.grouping.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>}
        {cfg?.export && <button type="button" className="cp-btn" disabled={!!cfg.export.reason} {...reasonAttrs(cfg.export.reason ?? null, 'cp-export-reason')} onClick={() => { if (!cfg.export!.reason) cfg.export!.onExport(); }}>{cfg.export.label ?? 'تصدير الصفحة الظاهرة CSV'}</button>}
        {cfg?.export?.reason && <DisabledReason id="cp-export-reason">{cfg.export.reason}</DisabledReason>}
      </div>
      <div className="cp-trailing">
        {cfg?.view && <div className="cp-views" role="group" aria-label="طريقة العرض">
          <button type="button" aria-pressed={cfg.view.mode === 'rows'} onClick={() => cfg.view!.onChange('rows')}>صفوف</button>
          <button type="button" aria-pressed={cfg.view.mode === 'cards'} onClick={() => cfg.view!.onChange('cards')}>كروت</button>
        </div>}
        {cfg?.pager && <div className="cp-pager">
          <button type="button" aria-label="الصفحة السابقة" disabled={!cfg.pager.canPrev} {...reasonAttrs(cfg.pager.prevReason ?? null, 'cp-prev-reason')} onClick={cfg.pager.onPrev}>‹</button>
          <span className="cp-range" dir="ltr">{range(cfg.pager)}</span>{cfg.pager.note && <span className="cp-range-note">{cfg.pager.note}</span>}
          <button type="button" aria-label="الصفحة التالية" disabled={!cfg.pager.canNext} {...reasonAttrs(cfg.pager.nextReason ?? null, 'cp-next-reason')} onClick={cfg.pager.onNext}>›</button>
          {/* سبب تعطيل السهم في نفس سطر الندّافة، مش سطر لوحده تحتها (ملاحظة أحمد 4 ديسمبر) */}
          {(cfg.pager.prevReason || cfg.pager.nextReason) && <span className="cp-reasons">
            {cfg.pager.prevReason && <DisabledReason id="cp-prev-reason">{cfg.pager.prevReason}</DisabledReason>}
            {cfg.pager.nextReason && <DisabledReason id="cp-next-reason">{cfg.pager.nextReason}</DisabledReason>}
          </span>}
        </div>}
      </div>
    </div>
  </section>;
}
