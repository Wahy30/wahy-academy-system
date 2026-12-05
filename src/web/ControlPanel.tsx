import './control-panel.css';
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { DisabledReason, reasonAttrs } from './disabled-reason';
import { Icon } from './icons';
import { NumRange } from './components';
import { controlPanelLabels as text } from './labels';
import { mountControlPanel, type OdooSlots } from './odoo-control-panel/mount';
import { SearchInput } from './search';
import type { PanelConfig, ViewMode } from './shell/ControlPanel';

const views = [{ value: 'rows', label: text.rows }, { value: 'cards', label: text.cards }];

export default function OdooControlPanel({ cfg, breadcrumbs, innerRef }: {
  cfg: PanelConfig; breadcrumbs: ReactNode; innerRef?: Ref<HTMLElement>;
}) {
  const [slots, setSlots] = useState<OdooSlots>();
  const [failed, setFailed] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const filterMenu = useRef<HTMLDetailsElement>(null);
  const instance = useRef<ReturnType<typeof mountControlPanel> | null>(null);
  const state = useRef(cfg);
  state.current = cfg;
  const view = cfg.view?.mode;
  const layout = () => ({ view: state.current.view?.mode ?? '', views: state.current.view ? views : [], labels: text });

  useEffect(() => {
    if (!host.current) return;
    let disposed = false;
    const mounted = mountControlPanel(host.current, layout(), {
      switchView: value => { if (value === 'rows' || value === 'cards') state.current.view?.onChange(value); },
      focusView: () => state.current.onFocusResults?.(),
    });
    instance.current = mounted;
    void mounted.ready.then(targets => {
      if (!disposed) setSlots(targets);
    }, error => {
      if (disposed) return;
      console.error('Could not mount the Odoo control panel', error);
      setFailed(true);
    });
    return () => {
      disposed = true;
      instance.current = null;
      mounted.destroy();
    };
  }, []);

  useEffect(() => { instance.current?.update(layout()); }, [view]);
  const exportId = useId();
  const actions = <>{breadcrumbs}<div className="wahy-odoo-actions">
    {cfg.actions}
    {cfg.export && <button type="button" className="secondary" disabled={!!cfg.export.reason}
      {...reasonAttrs(cfg.export.reason ?? null, exportId)} onClick={cfg.export.onExport}>
      {cfg.export.label ?? text.exportVisible}
    </button>}
    {cfg.export?.reason && <DisabledReason id={exportId}>{cfg.export.reason}</DisabledReason>}
  </div></>;
  const search = <>
    {cfg.search && <SearchInput {...cfg.search} />}
    {(cfg.filters || cfg.grouping) && <details className="control-panel-filter-menu" ref={filterMenu}>
      <summary aria-label={text.filterMenu}><Icon name="funnel" size={16} />{text.filters}</summary>
      {/* طلب أحمد 5 ديسمبر: القايمة تتقفل بعد ما يختار فلتر، ويتفتحها تاني لو عايز يختار غيره. */}
      <div className="control-panel-filter-options" onClick={event => {
        if ((event.target as HTMLElement).closest('button')) filterMenu.current?.removeAttribute('open');
      }}>
        {cfg.filters && <div className="wahy-odoo-filter-buttons">{cfg.filters}</div>}
        {cfg.grouping && <label>{text.grouping}<select value={cfg.grouping.value}
          onChange={event => cfg.grouping?.onChange(event.target.value)}>
          {cfg.grouping.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select></label>}
      </div>
    </details>}
  </>;
  const pager = cfg.pager && <ControlPanelPager pager={cfg.pager} />;

  return <section className="wahy-odoo-panel" aria-label={text.region} ref={innerRef}>
    <div ref={host} />
    {slots ? <>
      {createPortal(actions, slots.actions)}
      {createPortal(search, slots.search)}
      {createPortal(pager, slots.pager)}
    </> : failed ? <div className="control-panel-fallback">
      {actions}{search}{pager}
      {cfg.view && <label>{text.view}<select value={view} onChange={event => cfg.view?.onChange(event.target.value as ViewMode)}>
        {views.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select></label>}
    </div> : null}
    {!!cfg.facets?.length && <div className="wahy-odoo-facets" aria-label={text.activeFilters}>
      {cfg.facets.map(facet => <span key={facet.id}>{facet.label} {facet.value && <bdi>{facet.value}</bdi>}
        <button type="button" className="link" aria-label={text.removeFilter(facet.label)} onClick={facet.onRemove}>×</button>
      </span>)}
    </div>}
  </section>;
}

function ControlPanelPager({ pager }: { pager: NonNullable<PanelConfig['pager']> }) {
  const previousId = useId();
  const nextId = useId();
  return <nav className="control-panel-pager" aria-label={text.pagination}>
    <button type="button" className="secondary control-panel-previous" aria-label={text.previous} disabled={!pager.canPrev}
      {...reasonAttrs(pager.prevReason ?? null, previousId)} onClick={pager.onPrev}><span aria-hidden="true" /></button>
    {/* QA 5 ديسمبر: النطاق كان بيتقلب في العربي لأن الرقمين و«من» في نص واحد باتجاه واحد. بنفصلهم بعناصر صريحة الترتيب. */}
    {pager.total === 0
      // مفيش نتائج: «0-0 من 0» بتقرا كأنها رقم غلط، فنقولها بالعربي الصريح (قاعدة تطابق الأرقام)
      ? <span className="wahy-odoo-range" dir="rtl">{text.noResults}</span>
      : <span className="wahy-odoo-range" dir="rtl"><NumRange from={pager.from} to={pager.to} total={pager.total} separator={text.rangeSeparator} /></span>}
    <button type="button" className="secondary control-panel-next" aria-label={text.next} disabled={!pager.canNext}
      {...reasonAttrs(pager.nextReason ?? null, nextId)} onClick={pager.onNext}><span aria-hidden="true" /></button>
    {pager.note && <span className="wahy-odoo-pager-note">{pager.note}</span>}
    {pager.prevReason && <DisabledReason id={previousId}>{pager.prevReason}</DisabledReason>}
    {pager.nextReason && <DisabledReason id={nextId}>{pager.nextReason}</DisabledReason>}
  </nav>;
}
