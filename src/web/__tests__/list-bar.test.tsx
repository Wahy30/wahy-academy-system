import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Billing } from '../../modules/billing/ui/Billing';
import { ControlPanel, PanelHost } from '../shell/ControlPanel';
import type { Me } from '../api';
import { csvFilename, toCsv } from '../list/csv';
import { LIST_PAGE_SIZE_DESKTOP, LIST_PAGE_SIZE_MOBILE, listPageSize, pageRange } from '../list/page-size';
import { visible } from './bidi-text';

// حزمة الشريط (مواصفة أودو 14 المرفقة، البنود 1-6 بدون المفضلة):
// شرائح للفلاتر النشطة، تجميع بعدّاد، حجم صفحة واحد من مصدر واحد، وندّافة «من-إلى من الإجمالي»، وتصدير CSV.
const owner: Me = { user: { id: 'fictional-owner', name: 'مالك تجريبي', username: 'fake', role: 'owner', totp_enabled: true, mfa_required: true }, permissions: ['billing.read', 'billing.recordPayment', 'settings.manage'] };
const family = '01ARZ3NDEKTSV4RRFFQ69G5FAW';
const AL = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ulid = (n: number) => '01ARZ3NDEKTSV4RRFFQ69G5F' + AL[Math.floor(n / AL.length) % AL.length] + AL[n % AL.length];
const response = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
const width = (w: number) => Object.defineProperty(window, 'innerWidth', { value: w, configurable: true });

describe('list bar', () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); width(1024); });

  it('writes a CSV with a BOM-safe header and escapes separators and quotes', () => {
    const rows = [{ name: 'أسرة, واحدة', note: 'سطر "مهم"' }];
    const csv = toCsv([{ key: 'name', label: 'الأسرة', value: r => r.name }, { key: 'note', label: 'ملاحظة', value: r => r.note }], rows);
    expect(csv.split('\r\n')[0]).toBe('الأسرة,ملاحظة');
    expect(csv.split('\r\n')[1]).toBe('"أسرة, واحدة","سطر ""مهم"""');
    expect(csvFilename('invoices', new Date(2026, 11, 5))).toBe('invoices-2026-12-05.csv');
  });

  it('shows the pager as «from-to of total», and only the range when the total is not known yet', () => {
    expect(pageRange(1, 25, 183)).toBe('1-25 من 183');
    expect(pageRange(1, 2)).toBe('1-2');
  });

  it('renders one facet per active filter and removes only the clicked one', async () => {
    const removeStatus = vi.fn(), removeSearch = vi.fn();
    await act(async () => root.render(<ControlPanel page="billing" args={{}} onNavigate={() => {}} cfg={{ facets: [
      { id: 'status', label: 'حالة السداد', value: 'مسددة', onRemove: removeStatus },
      { id: 'search', label: 'بحث', value: 'INV-Q69G5FAX', onRemove: removeSearch },
    ] }} />));
    const chips = () => Array.from(host.querySelectorAll<HTMLButtonElement>('.cp-facet-x'));
    expect(chips()).toHaveLength(2);
    expect(host.querySelector('.cp-facets')?.textContent).toContain('مسددة');
    await act(async () => chips()[0]!.click());
    expect(removeStatus).toHaveBeenCalledTimes(1);
    expect(removeSearch).not.toHaveBeenCalled();
  });

  it('keeps the CSV export button out of reach when there is nothing to export, and says why', async () => {
    const onExport = vi.fn();
    await act(async () => root.render(<ControlPanel page="billing" args={{}} onNavigate={() => {}} cfg={{ export: { onExport, reason: 'مفيش صفوف ظاهرة للتصدير بالفلاتر الحالية.' } }} />));
    const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'تصدير الصفحة الظاهرة CSV')!;
    expect(button.disabled).toBe(true);
    await act(async () => button.click());
    expect(onExport).not.toHaveBeenCalled();
    expect(host.textContent).toContain('مفيش صفوف ظاهرة للتصدير');
  });

  it('pages the invoices and the drafts with the same size on a phone', async () => {
    width(390);
    expect(listPageSize()).toBe(LIST_PAGE_SIZE_MOBILE);
    const drafts = Array.from({ length: 30 }, (_, i) => ({ id: ulid(i + 1), family_id: family, family_name: 'أسرة ' + (i + 1), due_date: '2026-12-10', currency: 'USD', total: 9000, reference: null, returned: false, origin_invoice_id: null }));
    const fetch = vi.fn(async (url: string) => url.includes('/billing/invoice-drafts') ? response({ rows: drafts }) : response({ rows: [], next_cursor: null, total: 0 }));
    vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<Billing me={owner} />));
    await act(async () => {});
    // نفس الرقم في طلب الفواتير وفي ترقيم المسودات
    expect(fetch.mock.calls.map(c => String(c[0])).some(u => u.includes('limit=' + LIST_PAGE_SIZE_MOBILE))).toBe(true);
    const pager = host.querySelector('.billing-drafts-pager')!;
    expect(visible(pager.textContent)).toContain('1-25 من 30');
    // الصفحة التانية بتعرض الباقي بنفس الحجم
    const next = [...pager.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'مسودات: الصفحة التالية') as HTMLButtonElement;
    await act(async () => next.click());
    expect(visible(host.querySelector('.billing-drafts-pager')?.textContent)).toContain('26-30 من 30');
  // جدول المسودات كمان فيه عمود «#» (طلب أحمد 5 ديسمبر) ورقمه بيكمّل من offset صفحة المسودات.
  const draftTable = host.querySelectorAll('.lv-table')[0];
  expect([...(draftTable?.querySelectorAll('thead th') ?? [])].map(t => t.textContent)).toContain('#');
  expect((draftTable?.querySelector('tbody td.lv-num')?.textContent) ?? '').not.toBe('');
    expect(host.querySelectorAll('.billing-drafts-block .lv-table tbody tr')).toHaveLength(5);
  });

  it('draws one header per group and replaces the grouping when another one is picked', async () => {
    const base = { family_id: family, period_start: '2026-11-01', period_end: '2026-12-01', due_date: '2026-11-10', total: 4800 };
    const rows = [
      { ...base, id: ulid(1), reference: 'INV-Q69G5FAV', status: 'open', currency: 'USD' },
      { ...base, id: ulid(2), reference: 'INV-Q69G5FAX', status: 'paid', currency: 'EGP' },
      { ...base, id: ulid(3), reference: 'INV-Q69G5FAZ', status: 'open', currency: 'EGP' },
    ];
    const fetch = vi.fn(async (url: string) => url.includes('/billing/invoice-drafts') ? response({ rows: [] }) : response({ rows, next_cursor: null, total: 3 }));
    vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<PanelHost page="billing" args={{}} onNavigate={() => {}}><Billing me={owner} /></PanelHost>));
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(host.querySelector('.wahy-odoo-panel .control-panel-filter-options select')).toBeTruthy();
    });
    const select = () => host.querySelector('.wahy-odoo-panel .control-panel-filter-options select') as HTMLSelectElement;
    const pick = async (v: string) => { const el = select(); await act(async () => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }); await act(async () => {}); };
    const heads = () => [...host.querySelectorAll('.lv-table .lv-group-row td')].map(td => td.textContent);
    const bodyRows = () => host.querySelectorAll('.lv-table tbody tr').length;
    // بلا تجميع: 3 صفوف، ولا رأس مجموعة
    expect(bodyRows()).toBe(3);
    await pick('status');
    // رأس واحد لكل مجموعة، مش رأس قبل كل صف
    expect(heads()).toEqual(['غير مسددة (2)', 'مسددة (1)']);
    expect(bodyRows()).toBe(5);
    await pick('currency');
    // التجميع الجديد بيستبدل القديم: مفيش لافتة حالة سداد في الرؤوس
    expect(heads()).toEqual(['USD (1)', 'EGP (2)']);
    expect(bodyRows()).toBe(5);
    await pick('');
    expect(heads()).toEqual([]);
    expect(bodyRows()).toBe(3);
  });

  it('asks for the desktop size on a desktop and keeps one number per screen', () => {
    width(1280);
    expect(listPageSize()).toBe(LIST_PAGE_SIZE_DESKTOP);
    expect(LIST_PAGE_SIZE_DESKTOP).toBe(80);
  });
});
