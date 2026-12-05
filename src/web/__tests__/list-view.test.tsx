// الليست الموحد (4 ديسمبر 2026): صف 31-34px وخط 13px ورأس ثابت وcheckbox وترتيب أعمدة وكانبان بنفس البيانات.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ListView, type SortState } from '../list/ListView';

const css = readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8').replace(/\s+/g, ' ');
const tokens = readFileSync(new NodeURL('../tokens.css', import.meta.url), 'utf8').replace(/\s+/g, ' ');

type Row = { id: string; name: string; amount: number };
const rows: Row[] = [{ id: 'a', name: 'أسرة أولى', amount: 1200 }, { id: 'b', name: 'أسرة تانية', amount: 800 }];
const columns = [
  { key: 'name', label: 'الأسرة', render: (r: Row) => r.name, sortable: true },
  { key: 'amount', label: 'المبلغ', render: (r: Row) => String(r.amount), sortable: true, align: 'end' as const },
];
let host: HTMLDivElement, root: Root;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it('كثافة الليست في توكنز واحدة: صف 33px ورأس 34px وخط 13px', () => {
  expect(tokens).toContain('--list-row-h: 33px;');
  expect(tokens).toContain('--list-head-h: 34px;');
  expect(tokens).toContain('--list-font: 13px;');
  expect(css).toContain('.lv-table tbody td { height: var(--list-row-h);');
  expect(css).toContain('.lv-table thead th { position: sticky;');
});

it('بيرسم checkbox أول عمود وبيحدد الكل', async () => {
  let selected: string[] = [];
  await act(async () => root.render(<ListView label="الأسر" rows={rows} rowKey={r => r.id} columns={columns} selectable selected={selected} onSelect={ids => { selected = ids; }} />));
  const all = host.querySelector<HTMLInputElement>('input[aria-label="تحديد كل الصفوف"]')!;
  expect(all).toBeTruthy();
  await act(async () => all.click());
  expect(selected).toEqual(['a', 'b']);
});

it('رأس العمود بيرتب ويقلب الاتجاه ويعلن aria-sort', async () => {
  let sort: SortState | null = null;
  const render = async () => act(async () => root.render(<ListView label="الأسر" rows={rows} rowKey={r => r.id} columns={columns} sort={sort} onSort={s => { sort = s; }} />));
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('.lv-sort')!.click());
  expect(sort).toEqual({ key: 'name', dir: 'asc' });
  await render();
  expect(host.querySelector('th[aria-sort="ascending"]')).toBeTruthy();
  await act(async () => host.querySelector<HTMLButtonElement>('.lv-sort')!.click());
  expect(sort).toEqual({ key: 'name', dir: 'desc' });
});

it('الضغط على الصف بيفتح السجل', async () => {
  let opened = '';
  await act(async () => root.render(<ListView label="الأسر" rows={rows} rowKey={r => r.id} columns={columns} onOpen={r => { opened = r.id; }} />));
  await act(async () => host.querySelector<HTMLButtonElement>('tbody button.link')!.click());
  expect(opened).toBe('a');
});

it('الكانبان بيعرض نفس البيانات: الاسم والتاريخ والمبلغ والبادج', async () => {
  await act(async () => root.render(<ListView label="الأسر" rows={rows} rowKey={r => r.id} columns={columns} view="kanban" kanban={r => ({ title: r.name, date: '4 ديسمبر', amount: String(r.amount), badge: <span>مسددة</span>, sub: 'INV/1' })} />));
  const cards = host.querySelectorAll('[role="listitem"]');
  expect(cards.length).toBe(2);
  expect(cards[0]!.textContent).toContain('أسرة أولى');
  expect(cards[0]!.textContent).toContain('4 ديسمبر');
  expect(cards[0]!.textContent).toContain('1200');
  expect(cards[0]!.textContent).toContain('مسددة');
});

it('مفيش صفوف ← رسالة فاضية بدل جدول فاضي', async () => {
  await act(async () => root.render(<ListView label="الأسر" rows={[]} rowKey={r => r.id} columns={columns} />));
  expect(host.querySelector('table')).toBeNull();
  expect(host.textContent).toContain('مفيش بيانات.');
});

// طلب أحمد 5 ديسمبر: عمود «#» في الهيدر (ثابت معاه)، وعلى الموبايل رقم الصف يفضل ظاهر في الكارت.
it('عمود «#» بيرقّم الصفوف ويكمّل من offset الصفحة، والرقم ظاهر في كارت الموبايل', async () => {
  await act(async () => root.render(<ListView label="فواتير" rows={rows} rowKey={r => r.id} columns={columns} numbered rowOffset={80} />));
  expect([...host.querySelectorAll('thead th')].map(t => t.textContent)).toEqual(['#', 'الأسرة', 'المبلغ']);
  expect([...host.querySelectorAll('tbody td.lv-num')].map(t => t.textContent)).toEqual(['81', '82']);
  await act(async () => root.render(<ListView label="فواتير" rows={rows} rowKey={r => r.id} columns={columns} numbered rowOffset={80} view="kanban" kanban={r => ({ title: r.name })} />));
  expect([...host.querySelectorAll('.lv-card-num')].map(t => t.textContent)).toEqual(['81', '82']);
});
