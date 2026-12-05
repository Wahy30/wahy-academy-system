import { useEffect, useState, type ReactNode } from 'react';

// الليست الموحد (مواصفة 4 ديسمبر 2026): مكوّن واحد لكل الشاشات — صف 31-34px، خط 13px،
// رأس ثابت، checkbox أول عمود، أعمدة قابلة للترتيب، وكانبان بنفس البيانات على الشاشات الضيقة.
export type SortState = { key: string; dir: 'asc' | 'desc' };
export type ListColumn<T> = { key: string; label: string; render: (row: T) => ReactNode; sortable?: boolean; width?: string; align?: 'start' | 'end' };
export type KanbanCard = { title: string; date?: string; amount?: string; badge?: ReactNode; sub?: string; actions?: ReactNode };
export type ListViewProps<T> = {
  label: string;
  rows: T[];
  rowKey: (row: T) => string;
  columns: ListColumn<T>[];
  onOpen?: (row: T) => void;
  /** الضغط على أي مكان في الصف يفتح السجل (قرار أحمد 4 ديسمبر: مفيش عمود إجراء) */
  onRowClick?: (row: T) => void;
  selectable?: boolean;
  selected?: string[];
  onSelect?: (ids: string[]) => void;
  sort?: SortState | null;
  onSort?: (next: SortState) => void;
  view?: 'list' | 'kanban';
  kanban?: (row: T) => KanbanCard;
  /** تجميع حقيقي: بيرجّع اسم المجموعة لكل صف، والمكوّن بيرسم رأس مجموعة قبل صفوفها. */
  groupBy?: (row: T) => string | null;
  empty?: ReactNode;
  /** عمود «#» بأرقام الصفوف (طلب أحمد 5 ديسمبر) — بيتثبت مع الهيدر وقت السكرول الأفقي. */
  numbered?: boolean;
  /** رقم أول صف في الصفحة (offset) عشان الترقيم يكمّل عبر الصفحات. */
  rowOffset?: number;
};

/** الافتراضي: ليست على الكمبيوتر وكانبان على الموبايل — نفس المكوّن، القرار على عرض الشاشة. */
export function useDefaultView(): 'list' | 'kanban' {
  const [view, setView] = useState<'list' | 'kanban'>(() => (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 700px)').matches ? 'kanban' : 'list'));
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 700px)');
    const on = () => setView(mq.matches ? 'kanban' : 'list');
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return view;
}

export function ListView<T>({ label, rows, rowKey, columns, onOpen, onRowClick, selectable, selected = [], onSelect, sort, onSort, view = 'list', kanban, groupBy, empty, numbered, rowOffset = 0 }: ListViewProps<T>) {
  const toggle = (id: string) => onSelect?.(selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id]);
  const allSelected = rows.length > 0 && rows.every(r => selected.includes(rowKey(r)));
  const nextSort = (key: string): SortState => ({ key, dir: sort?.key === key && sort.dir === 'asc' ? 'desc' : 'asc' });
  if (!rows.length) return <div className="list-view" data-view={view}>{empty ?? <p className="list-empty">مفيش بيانات.</p>}</div>;
  // عدّاد كل مجموعة (مواصفة أودو §3: الرأس بيعرض «اسم المجموعة (العدد)»)
  const groupCount = new Map<string, number>();
  if (groupBy) for (const row of rows) { const g = groupBy(row); if (g) groupCount.set(g, (groupCount.get(g) ?? 0) + 1); }
  const groupText = (g: string) => `${g} (${groupCount.get(g) ?? 0})`;
  // صفوف الليست مع رؤوس المجموعات: رأس واحد لكل مجموعة (مش رأس قبل كل صف)،
  // والصفوف بتتلم جوه مجموعتها بترتيب ظهور المجموعة الأول — زي أودو §3.
  const items: ({ g: string } | { r: T })[] = [];
  if (groupBy) {
    const order: string[] = [];
    const buckets = new Map<string, T[]>();
    for (const row of rows) {
      const g = groupBy(row);
      if (!g) { items.push({ r: row }); continue; }
      if (!buckets.has(g)) { buckets.set(g, []); order.push(g); }
      buckets.get(g)!.push(row);
    }
    for (const g of order) { items.push({ g }); for (const row of buckets.get(g)!) items.push({ r: row }); }
  } else for (const row of rows) items.push({ r: row });
  // رقم كل صف على الشاشة (مع offset الصفحة) — بيظهر في عمود «#» وفي كارت الموبايل.
  const numberOf = new Map<string, number>();
  { let seq = rowOffset; for (const item of items) if (!('g' in item)) numberOf.set(rowKey(item.r), ++seq); }
  if (view === 'kanban' && kanban) {
    return <div className="list-view" data-view="kanban" role="list" aria-label={label}>
      {items.map(item => 'g' in item ? <p key={'g:' + item.g} className="lv-group" role="presentation">{groupText(item.g)}</p> : (() => {
        const row = item.r, card = kanban(row);
        return <div role="listitem" key={rowKey(row)} className="lv-card" tabIndex={onOpen ? 0 : undefined} onClick={onOpen ? () => onOpen(row) : undefined} onKeyDown={onOpen ? e => { if (e.key === 'Enter') onOpen(row); } : undefined}>
          <div className="lv-card-top">{numbered && <span className="lv-card-num">{numberOf.get(rowKey(row))}</span>}<strong>{card.title}</strong>{card.date && <span className="lv-card-date">{card.date}</span>}</div>
          {card.amount && <div className="lv-card-amount">{card.amount}</div>}
          <div className="lv-card-bottom">{card.badge}{card.sub && <span className="lv-card-sub">{card.sub}</span>}{card.actions}</div>
        </div>;
      })())}
    </div>;
  }
  return <div className="list-view" data-view="list">
    <table className="lv-table" aria-label={label}>
      <thead><tr>
        {selectable && <th className="lv-check"><input type="checkbox" aria-label="تحديد كل الصفوف" checked={allSelected} onChange={() => onSelect?.(allSelected ? [] : rows.map(rowKey))} /></th>}
        {numbered && <th className="lv-num" scope="col">#</th>}
        {columns.map(c => <th key={c.key} style={c.width ? { width: c.width } : undefined} className={c.align === 'end' ? 'lv-end' : undefined} aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
          {c.sortable && onSort ? <button type="button" className="lv-sort" onClick={() => onSort(nextSort(c.key))}>{c.label}{sort?.key === c.key && <span aria-hidden="true">{sort.dir === 'asc' ? ' ↑' : ' ↓'}</span>}</button> : c.label}
        </th>)}
      </tr></thead>
      <tbody>
        {items.map(item => 'g' in item ? <tr key={'g:' + item.g} className="lv-group-row"><td colSpan={columns.length + (selectable ? 1 : 0) + (numbered ? 1 : 0)}>{groupText(item.g)}</td></tr> : (() => {
          const row = item.r, id = rowKey(row);
          return <tr key={id} className={[selected.includes(id) ? 'lv-selected' : '', onRowClick ? 'lv-clickable' : ''].join(' ').trim() || undefined} onClick={onRowClick ? () => onRowClick(row) : undefined}>
            {selectable && <td className="lv-check"><input type="checkbox" aria-label="تحديد الصف" checked={selected.includes(id)} onChange={() => toggle(id)} /></td>}
            {numbered && <td className="lv-num">{numberOf.get(id)}</td>}
            {columns.map((c, i) => <td key={c.key} className={c.align === 'end' ? 'lv-end' : undefined}>
              {i === 0 && onOpen && !onRowClick ? <button type="button" className="link" onClick={() => onOpen(row)}>{c.render(row)}</button> : c.render(row)}
            </td>)}
          </tr>;
        })())}
      </tbody>
    </table>
  </div>;
}
