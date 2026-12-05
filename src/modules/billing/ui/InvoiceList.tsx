import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Me } from '../../../web/api';
import { EmptyState, ErrorState, LoadingState, NumRange } from '../../../web/components';
import { formatDate } from '../../../web/format';
import { useResource } from '../../../web/useResource';
import { ListView, useDefaultView, type ListColumn, type SortState } from '../../../web/list/ListView';
import { useToolbar, type Facet } from '../../../web/shell/ControlPanel';
import { controlPanelLabels as text } from '../../../web/labels';
import { normalizeDigits } from '../../../shared/search';
import { billingGaps, canRecord, canReturn, invoiceDrafts, invoices, validCurrency, validInvoiceReference, type DraftRow, type Invoice, type InvoiceStatus, type Page } from './client';
import { listPageSize } from '../../../web/list/page-size';
import { exportRowsFor, nameStateLabel } from './export-rows';
import { csvFilename, downloadCsv, toCsv } from '../../../web/list/csv';
import { moneyText } from './money';
import { Badge, Money, RECORD_PAYMENT_NOTE, ReturnedVoidNote, SettlementBadge, UnavailableInline, noInvoiceReference } from './parts';

// شاشة الفواتير بالليست الموحد (مواصفة 4 ديسمبر 2026): شريط التحكم بيملك البحث والفلاتر والندّافة،
// والليست كثيفة زي أودو (صف 31-34px، checkbox أول عمود، أعمدة قابلة للترتيب، 80 صف للصفحة، وكانبان على الموبايل).
type Row = { kind: 'invoice'; inv: Invoice } | { kind: 'draft'; draft: DraftRow };
const rowId = (r: Row) => r.kind === 'invoice' ? r.inv.id : r.draft.id;
const QUICK = Object.entries(text.invoiceFilters) as [keyof typeof text.invoiceFilters, string][];
function subscribePageSize(notify: () => void) {
  window.addEventListener('resize', notify);
  return () => window.removeEventListener('resize', notify);
}

export function InvoiceList({ me, revision, name, onOpenInvoice, onEditDraft, onRecordPayment, onNewPayment, onReturnToDraft, onRequestPayment, canRequestPayment }: {
  me: Me; revision: number;
  name: (id: string, fromRow?: string | null, state?: string | null) => string;
  onOpenInvoice: (id: string) => void;
  onEditDraft: (familyId: string, draftId?: string) => void;
  onRecordPayment: (invoice: Invoice) => void;
  onNewPayment: () => void;
  onReturnToDraft: (id: string) => void;
  onRequestPayment?: () => void;
  canRequestPayment?: boolean;
}) {
  const [status, setStatus] = useState<InvoiceStatus | 'draft' | 'review' | ''>('');
  const [cursors, setCursors] = useState<{ id: string; offset: number }[]>([]);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortState | null>({ key: 'due_date', dir: 'desc' });
  const [groupBy, setGroupBy] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [draftPage, setDraftPage] = useState(0);
  const defaultView = useDefaultView();
  const [viewOverride, setViewOverride] = useState<'list' | 'kanban' | null>(null);
  const view = viewOverride ?? defaultView;
  const pageSize = useSyncExternalStore(subscribePageSize, listPageSize, listPageSize);
  const results = useRef<HTMLDivElement>(null);
  const typed = normalizeDigits(search.trim()).replace(/^inv(?=[/-])/i, 'INV');
  const reference = validInvoiceReference(typed) ? typed : undefined;
  const updateSearch = (value: string) => {
    setSearch(value);
    setCursors([]);
    setSelected([]);
    setDraftPage(0);
  };
  const updateStatus = (value: typeof status) => {
    setStatus(value);
    setCursors([]);
    setSelected([]);
    setDraftPage(0);
  };
  // البحث بيمشي على السيرفر (q) — نفس مسار الفلاتر، فالعدّاد والندّافة بيتقاسوا عليه.
  const serverSearch = typed && !reference ? typed : undefined;
  const invoicePage = useResource(status === 'draft' ? null : JSON.stringify([pageSize, cursors, revision, status, reference ?? null, serverSearch ?? null]), s => invoices(me, s, cursors.at(-1)?.id, undefined, status && status !== 'draft' && status !== 'review' ? status : undefined, reference, status === 'review' ? 'required' : undefined, serverSearch));
  const draftsRes = useResource(canRecord(me) ? JSON.stringify(['drafts', revision]) : null, s => invoiceDrafts(me, s));

  const page = invoicePage.resource.status === 'ready' ? invoicePage.resource.data : null;
  // فلتر «مسودات» بيعرض المسودات بس — الصفوف الصادرة بتتشال، والعكس.
  const invoicesRows = (page?.rows ?? []).filter(r => status === 'draft' ? false : status === 'review' ? true : (!status || r.status === status));
  // المسودات بتظهر في أول صفحة بس، ومع فلتر «مسودات» أو «الكل»
  const draftRows = cursors.length === 0 && (!status || status === 'draft') && draftsRes.resource.status === 'ready' ? draftsRes.resource.data : [];
  // المسودات مش في طلب السيرفر، فبحثها محلي؛ الفواتير بتيجي مفلترة من السيرفر.
  // Drafts have their own page and never count toward the issued invoice total.
  const draftList: Row[] = draftRows.filter(draft => !typed || (reference
    ? draft.reference === reference : (draft.reference ?? '').includes(typed)))
    .map(draft => ({ kind: 'draft', draft }));
  const rows: Row[] = invoicesRows.map(inv => ({ kind: 'invoice', inv }));

  const value = (r: Row) => r.kind === 'invoice' ? {
    family: name(r.inv.family_id, r.inv.family_name, r.inv.family_name_state),
    reference: r.inv.reference ?? noInvoiceReference,
    total: r.inv.total, currency: r.inv.currency, due: r.inv.due_date, status: r.inv.status,
    remaining: billingGaps.remaining(r.inv),
  } : {
    family: name(r.draft.family_id, r.draft.family_name),
    reference: r.draft.reference ?? 'مسودة',
    total: r.draft.total, currency: r.draft.currency, due: r.draft.due_date, status: 'draft',
    remaining: null,
  };
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const sign = sort.dir === 'asc' ? 1 : -1;
    const key = (r: Row) => {
      const v = value(r);
      if (sort.key === 'family') return v.family;
      if (sort.key === 'total') return v.total;
      if (sort.key === 'status') return v.status;
      if (sort.key === 'remaining') return v.remaining ?? -1;
      return v.due;
    };
    return [...rows].sort((a, b) => {
      const x = key(a), y = key(b);
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * sign;
      return String(x).localeCompare(String(y), 'ar') * sign;
    });
  }, [rows, sort]);

  const returnAction = (row: Row) => row.kind === 'invoice' && canReturn(me) && row.inv.status !== 'void'
    ? <button type="button" className="link billing-return-to-draft"
      onClick={event => { event.stopPropagation(); onReturnToDraft(row.inv.id); }}
      onKeyDown={event => event.stopPropagation()}>{text.returnToDraft}</button>
    : null;
  const columns: ListColumn<Row>[] = [
    { key: 'family', label: 'الأسرة / الفاتورة', sortable: true, render: r => {
      const v = value(r);
      return <div className="billing-cell">
        {r.kind === 'draft'
          ? <button type="button" className="link billing-family billing-heading-link" onClick={() => onEditDraft(r.draft.family_id, r.draft.id)}>{v.family}</button>
          : <button type="button" className="link billing-family billing-heading-link" onClick={() => onOpenInvoice(r.inv.id)}>{v.family}</button>}
        {/* المسودة اللي لسه من غير رقم: الحالة عندها عمودها بالبادج، فمفيش كلمة «مسودة» تتكرر هنا (ملاحظة أحمد 4 ديسمبر) */}
        {r.kind === 'draft'
          ? (v.reference !== 'مسودة' ? <button type="button" className="link billing-invoice-link" onClick={() => onEditDraft(r.draft.family_id, r.draft.id)}><bdi dir="ltr">{v.reference}</bdi></button> : null)
          : <button type="button" className="link billing-invoice-link" onClick={() => onOpenInvoice(r.inv.id)}>فاتورة <bdi dir="ltr">{v.reference}</bdi></button>}
        {r.kind === 'draft' ? (r.draft.returned && <span className="billing-note"> · رجعت لمسودة</span>) : <ReturnedVoidNote row={r.inv}/>}
        {returnAction(r)}
      </div>;
    } },
    { key: 'total', label: 'قيمة الفاتورة', align: 'end', sortable: true, render: r => { const v = value(r); return <Money amount={v.total} currency={v.currency}/>; } },
    { key: 'due_date', label: 'الاستحقاق', sortable: true, render: r => formatDate(value(r).due, 'مش محدد') },
    { key: 'status', label: 'حالة السداد', sortable: true, render: r => r.kind === 'draft' ? <Badge status="draft"/> : <SettlementBadge status={r.inv.status}/> },
    { key: 'remaining', label: 'المتبقي', align: 'end', sortable: true, render: r => {
      if (r.kind === 'draft') return <span className="billing-note">لسه ما اتحسبش</span>;
      const rem = billingGaps.remaining(r.inv);
      return rem === null ? <UnavailableInline/> : <Money amount={rem} currency={r.inv.currency}/>;
    } },
  ];

  // الشرائح: الفلاتر النشطة ظاهرة في الشريط، و× بيشيل الفلتر ده بس.
  const statusLabel = text.invoiceFilters[status];
  const facets: Facet[] = [
    ...(status && statusLabel ? [{ id: 'status', label: text.settlementStatus, value: statusLabel, onRemove: () => updateStatus('') }] : []),
    ...(typed ? [{ id: 'search', label: text.search, value: typed, onRemove: () => updateSearch('') }] : []),
  ];
  const csvColumns = [
    { key: 'family', label: 'الأسرة', value: (r: Row) => value(r).family },
    { key: 'reference', label: 'رقم الفاتورة', value: (r: Row) => value(r).reference },
    { key: 'total', label: 'قيمة الفاتورة', value: (r: Row) => moneyText(value(r).total, value(r).currency) },
    { key: 'due', label: 'الاستحقاق', value: (r: Row) => formatDate(value(r).due, 'مش محدد') },
    { key: 'status', label: 'حالة السداد', value: (r: Row) => r.kind === 'draft' ? 'مسودة' : (text.invoiceFilters[r.inv.status]) },
    // حالة الاسم في الملف بس — مش عمود في الجدول (قرار المنسق 5 ديسمبر).
    { key: 'name_state', label: 'حالة الاسم', value: (r: Row) => r.kind === 'draft' ? 'مسودة' : nameStateLabel(r.inv.family_name_state) },
    { key: 'remaining', label: 'المتبقي', value: (r: Row) => { if (r.kind === 'draft') return 'لسه ما اتحسبش'; const rem = billingGaps.remaining(r.inv); return rem === null ? 'مش متاح' : moneyText(rem, r.inv.currency); } },
  ];

  const total = page?.total;
  // حجم واحد للصفحة على الشاشة (موبايل 25 / ديسكتوب 80) — الفواتير والمسودات بنفس الرقم.
  // المسودات بتترقّم بنفس الحجم بدل ما تتفتح كلها مرة واحدة (كانت بتطلع 1-80 جنب 1-25 في نفس الشاشة).
  const draftPages = Math.max(1, Math.ceil(draftList.length / pageSize));
  const draftIndex = Math.min(draftPage, draftPages - 1);
  const draftWindow = draftList.slice(draftIndex * pageSize, draftIndex * pageSize + pageSize);
  const exportRows: Row[] = exportRowsFor(status, sorted, draftWindow);
  const offset = cursors.at(-1)?.offset ?? 0;
  const from = invoicesRows.length ? offset + 1 : 0;
  const to = invoicesRows.length ? offset + invoicesRows.length : 0;
  useToolbar({
    variant: 'odoo',
    onFocusResults: () => results.current?.focus(),
    actions: <>
      {canRecord(me) ? <button type="button" className="primary-action" onClick={onNewPayment}>{text.recordPayment}</button> : <span className="billing-notice" role="note">{RECORD_PAYMENT_NOTE()}</span>}
      {canRequestPayment && onRequestPayment && <button type="button" className="billing-secondary" onClick={onRequestPayment}>{text.requestPayment}</button>}
      <button type="button" className="billing-secondary" onClick={invoicePage.reload}>{text.refreshList}</button>
    </>,
    search: { label: text.invoiceSearch, value: search, onChange: updateSearch, placeholder: text.invoicePlaceholder },
    facets,
    export: {
      // لحد ما endpoint التصدير الكامل يتبني (بيلد ج)، النص بيقول إنه بيصدّر الظاهر بس — محدش يفتكره بيصدّر الكل.
      label: text.exportVisible,
      // التصدير بياخد نفس الصفوف اللي على الشاشة بعد الفلاتر: جدول الفواتير، أو صفحة المسودات لو الفلتر «مسودات».
      // مش الاتنين مع بعض — ده اللي طلّع 160 صف بدل 80 (عيب QA 5 ديسمبر).
      reason: exportRows.length ? null : text.exportEmpty,
      onExport: () => downloadCsv(csvFilename('invoices'), toCsv(csvColumns, exportRows)),
    },
    filters: <>
      {QUICK.filter(([key]) => key !== 'draft' || canRecord(me)).map(([key, label]) =>
        <button type="button" key={key} className="secondary wahy-odoo-filter-chip" aria-pressed={status === key} onClick={() => updateStatus(key)}>{label}</button>)}
    </>,
    grouping: {
      value: groupBy,
      options: [{ value: '', label: text.noGrouping }, { value: 'status', label: text.settlementStatus }, { value: 'currency', label: text.currency }],
      onChange: setGroupBy,
    },
    view: { mode: view === 'kanban' ? 'cards' : 'rows', onChange: m => setViewOverride(m === 'cards' ? 'kanban' : 'list') },
    pager: status !== 'draft' && page ? {
      from, to, total,
      canPrev: cursors.length > 0, canNext: !!page?.next_cursor,
      prevReason: cursors.length ? null : text.firstPage,
      nextReason: page?.next_cursor ? null : text.lastPage,
      onPrev: () => { setCursors(c => c.slice(0, -1)); setSelected([]); },
      onNext: () => { const n = page?.next_cursor; if (n) { setCursors(c => [...c, { id: n, offset: to }]); setSelected([]); } },
    } : undefined,
  }, JSON.stringify([cursors, pageSize, revision, status, search, groupBy, sort, view, page?.rows, total, page?.next_cursor,
    selected, draftIndex, draftList]));

  const groupLabel = groupBy === 'status' ? (r: Row) => value(r).status === 'open' ? 'غير مسددة' : value(r).status === 'partial' ? 'مسددة جزئيًا' : value(r).status === 'paid' ? 'مسددة' : value(r).status === 'void' ? 'ملغاة' : 'مسودات'
    : groupBy === 'currency' ? (r: Row) => value(r).currency
    : undefined;

  return <div ref={results} tabIndex={-1}>
    {invoicePage.resource.status === 'loading' && !page && <LoadingState/>}
    {invoicePage.resource.status === 'error' && <ErrorState message={invoicePage.resource.message} retry={invoicePage.reload}/>}
    {status === 'draft' && draftsRes.resource.status === 'loading' && <LoadingState />}
    {status === 'draft' && draftsRes.resource.status === 'error' &&
      <ErrorState message={draftsRes.resource.message} retry={draftsRes.reload} />}
    {status === 'draft' && draftsRes.resource.status === 'ready' && !draftList.length &&
      <EmptyState message="لا توجد مسودات مطابقة." />}
    {draftList.length > 0 && <section className="billing-drafts-block" aria-label="مسودات">
      <h3>مسودات
        {draftPages > 1 && <span className="billing-drafts-pager">
          <button type="button" className="link" aria-label="مسودات: الصفحة السابقة" disabled={draftIndex === 0} onClick={() => setDraftPage(draftIndex - 1)}>‹</button>
          <span className="cp-range"><NumRange from={(draftIndex * pageSize + 1).toLocaleString('ar-EG-u-nu-latn')} to={(draftIndex * pageSize + draftWindow.length).toLocaleString('ar-EG-u-nu-latn')} total={draftList.length.toLocaleString('ar-EG-u-nu-latn')} /></span>
          <button type="button" className="link" aria-label="مسودات: الصفحة التالية" disabled={draftIndex >= draftPages - 1} onClick={() => setDraftPage(draftIndex + 1)}>›</button>
        </span>}
      </h3>
      <ListView
        label="مسودات"
        rows={draftWindow}
        rowKey={rowId}
        numbered
        rowOffset={draftIndex * pageSize}
        columns={columns}
        onRowClick={r => r.kind === 'draft' ? onEditDraft(r.draft.family_id, r.draft.id) : onOpenInvoice(r.inv.id)}
        onOpen={r => r.kind === 'draft' ? onEditDraft(r.draft.family_id, r.draft.id) : onOpenInvoice(r.inv.id)}
        view={view}
        empty={<EmptyState message="لا توجد مسودات."/>}
      />
      <p className="hint">المسودات مش محسوبة في إجمالي الفواتير تحت.</p>
    </section>}
    {selected.length > 0 && <p className="hint" role="status">{selected.length} محددة. <button type="button" className="link" onClick={() => setSelected([])}>إلغاء التحديد</button></p>}
    {page && <ListView
      label="الفواتير"
      rows={sorted}
      rowKey={rowId}
      numbered
      rowOffset={offset}
      columns={columns}
      onRowClick={r => r.kind === 'draft' ? onEditDraft(r.draft.family_id, r.draft.id) : onOpenInvoice(r.inv.id)}
      onOpen={r => r.kind === 'draft' ? onEditDraft(r.draft.family_id, r.draft.id) : onOpenInvoice(r.inv.id)}
      selectable
      selected={selected}
      onSelect={setSelected}
      sort={sort}
      onSort={setSort}
      view={view}
      groupBy={groupLabel}
      kanban={r => { const v = value(r); return {
        title: v.family,
        date: formatDate(v.due, 'مش محدد'),
        amount: moneyText(v.total, v.currency),
        badge: r.kind === 'draft' ? <Badge status="draft"/> : <SettlementBadge status={r.inv.status}/>,
        actions: returnAction(r),
        sub: r.kind === 'draft' ? (v.reference !== 'مسودة' ? v.reference : undefined) : 'فاتورة ' + v.reference,
      }; }}
      empty={<EmptyState message={status || typed ? 'لا توجد فواتير مطابقة للفلتر الحالي.' : 'لا توجد فواتير مسجلة.'}/>}
    />}
    {invoicesRows.some(i => billingGaps.remaining(i) === null) && <p className="billing-table-note">الرصيد مش متاح من النظام دلوقتي. «مش متاح» مش معناها إن الرصيد صفر.</p>}
    {futureLine(page?.future_total).map(f => <p className="billing-table-note" key={f.currency}>منها {futureCount(f.count)} لفترات مستقبلية بإجمالي <Money amount={f.total} currency={f.currency} />. الفترات دي التزام عن سنة جاية، عشان كده بتظهر في الختامي من غير ما تغيّر حساب الفترة الحالية.</p>)}
  </div>;
}

// «منها N فواتير لفترات مستقبلية» — العدّ والإجمالي من السيرفر على نفس الفلاتر، مش من الصفحة المحمّلة.
const futureCount = (n: number) => (n === 1 ? 'فاتورة واحدة' : n === 2 ? 'فاتورتين' : n <= 10 ? n + ' فواتير' : n + ' فاتورة');
function futureLine(rows: Page<Invoice>['future_total']) {
  if (!Array.isArray(rows)) return [];
  return rows.filter(f => f && validCurrency(f.currency) && Number.isSafeInteger(f.count) && f.count > 0 && Number.isSafeInteger(f.total) && f.total >= 0);
}
