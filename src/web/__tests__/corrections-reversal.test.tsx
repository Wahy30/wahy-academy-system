// QA-I14: the reversal form with real input events — type the payment number, load it, choose, confirm, submit.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api';
import { Corrections } from '../../modules/billing/ui/Corrections';
const me: Me = { user: { id: 'fictional-owner', name: 'تجريبي', username: 'fake', role: 'owner', totp_enabled: true, mfa_required: true }, permissions: ['billing.read', 'billing.recordPayment', 'settings.manage', 'families.read', 'account.self'] };
const PAY = '01J00000000000000000000001', PAY2 = '01J00000000000000000000002', INV = '01J00000000000000000000009', FAM = '01J00000000000000000000008';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const facts = (id: string, reversed = false) => ({ payment: { id, family_id: FAM, amount: 12000, currency: 'USD', paid_at: '2026-11-30T10:00:00.000Z', kind: 'payment', reversed, refunded: 0 }, allocations: [{ id: '01J00000000000000000000007', invoice_id: INV, amount: 12000, invoice_status: reversed ? 'open' : 'paid', invoice_balance: reversed ? 12000 : 0, invoice_reference: 'INV-00000009' }] });
describe('payment reversal form', () => {
  let host: HTMLDivElement, root: Root, fetch: ReturnType<typeof vi.fn>, reversed: boolean;
  beforeEach(() => {
    reversed = false;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    fetch = vi.fn(async (u: string, init?: RequestInit) => {
      const url = String(u);
      if (url.includes('allocations')) return json(facts(url.includes(PAY2) ? PAY2 : PAY, reversed));
      if (url.includes('/billing/payment-reversals')) { if (init?.method === 'POST') reversed = true; return json({ reversal_id: '01J00000000000000000000006' }); }
      if (url.includes('/billing/overdue')) return json({ currency: 'USD', grace_days: 3, cutoff: '2026-11-27', invoices: [] });
      if (url.includes('/billing/refund-setup')) return json({ enabled: false, requesters: [], pending: [] });
      void init; return json({ families: [], teachers: [], rows: [], next_cursor: null });
    });
    vi.stubGlobal('fetch', fetch);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const section = () => host.querySelector('[aria-labelledby="reversal-h"]')!;
  const typeInto = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => { Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  const button = (text: string) => Array.from(section().querySelectorAll('button')).find((b) => b.textContent === text)!;
  async function load(id: string) {
    const input = section().querySelector<HTMLInputElement>('input[placeholder="PAY/2026/00001"]')!;
    await act(async () => typeInto(input, id));
    await act(async () => button('هات بيانات الدفعة').click());
    return input;
  }
  it('بند 9: خانة عكس الدفعة تقبل رقم الدفعة المقروء PAY/YYYY/NNNNN زي المعرّف الداخلي', async () => {
    await act(async () => root.render(<Corrections me={me} />));
    const input = await load('PAY/2026/00001');
    expect(input.value).toBe('PAY/2026/00001');
    expect(fetch.mock.calls.some(([u]) => String(u).includes('/billing/payment-allocations?reference=PAY%2F2026%2F00001'))).toBe(true);
    expect(section().textContent).toContain('متخصصة على فاتورة واحدة');
  });
  it('enables «اعكس الدفعة» after load + confirm, keeps the typed number, and posts the reversal', async () => {
    await act(async () => root.render(<Corrections me={me} />));
    const input = await load(PAY);
    expect(input.value).toBe(PAY);
    expect(section().textContent).toContain('متخصصة على فاتورة واحدة');
    const submit = button('اعكس الدفعة');
    expect(submit.disabled).toBe(true);
    const written = section().querySelector('textarea')!;
    await act(async () => typeInto(written, 'قبض مسجل بالخطأ'));
    expect(submit.disabled).toBe(true);
    const sure = section().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => sure.click());
    expect(sure.checked).toBe(true);
    expect(submit.disabled).toBe(false);
    expect(input.value).toBe(PAY);
    await act(async () => submit.click());
    const post = fetch.mock.calls.find(([u, i]) => String(u).includes('/billing/payment-reversals') && i?.method === 'POST')!;
    expect(JSON.parse(String(post[1]!.body))).toMatchObject({ payment_id: PAY, currency: 'USD', mode: 'cash_correction', reason_code: 'recording_error', reversal_reason: 'قبض مسجل بالخطأ' });
    // ChatGPT M206-M02: رسالة نجاح خاصة بالوضع + حالة كل فاتورة متأثرة ورصيدها الفعلي بعد التحديث.
    expect(section().textContent).toContain('اتعكست الدفعة كتصحيح نقدي مسجل في الدفاتر');
    expect(section().textContent).not.toContain('والفواتير رجعت مفتوحة بالمبلغ ده');
    expect(section().textContent).toContain('غير مسددة');
  });
  it('to_credit success says the amount became family credit, not a cash refund, and shows the resulting invoice state', async () => {
    await act(async () => root.render(<Corrections me={me} />));
    await load(PAY);
    const modeSel = Array.from(section().querySelectorAll('select')).find((s) => s.querySelector('option')?.getAttribute('value') === 'cash_correction')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(modeSel, 'to_credit'); modeSel.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => typeInto(section().querySelector('textarea')!, 'قبض مسجل بالخطأ'));
    await act(async () => section().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => button('اعكس الدفعة').click());
    expect(section().textContent).toContain('المبلغ بقى رصيد للأسرة، مش مرتجع نقدي');
    expect(section().textContent).toContain('غير مسددة');
  });
  it('Dot 13: the recorder cannot reverse their own payment — the notice names that, not the generic permission text', async () => {
    fetch.mockImplementation(async (u: string, init?: RequestInit) => {
      const url = String(u);
      if (url.includes('allocations')) return json(facts(PAY));
      if (url.includes('/billing/payment-reversals')) return json({ error: { code: 'forbidden', message: 'مسجل السداد لا يعكسه بنفسه' } }, 403);
      if (url.includes('/billing/overdue')) return json({ currency: 'USD', grace_days: 3, cutoff: '2026-11-27', invoices: [] });
      if (url.includes('/billing/refund-setup')) return json({ enabled: false, requesters: [], pending: [] });
      void init; return json({ families: [], teachers: [], rows: [], next_cursor: null });
    });
    await act(async () => root.render(<Corrections me={me} />));
    await load(PAY);
    await act(async () => typeInto(section().querySelector('textarea')!, 'قبض مسجل بالخطأ'));
    await act(async () => section().querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => button('اعكس الدفعة').click());
    expect(section().textContent).toContain('مينفعش تعكس الدفعة دي بنفسك لأنك أنت اللي سجلتها');
    expect(section().textContent).not.toContain('مش مسموحلك');
  });
  it('a confirmation does not carry over to another payment or another reason', async () => {
    await act(async () => root.render(<Corrections me={me} />));
    await load(PAY);
    const sure = () => section().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const written = () => section().querySelector('textarea')!;
    await act(async () => typeInto(written(), 'قبض مسجل بالخطأ'));
    await act(async () => sure().click());
    expect(button('اعكس الدفعة').disabled).toBe(false);
    await load(PAY2);
    expect(sure().checked).toBe(false);
    expect(button('اعكس الدفعة').disabled).toBe(true);
    await act(async () => typeInto(written(), 'قبض مسجل بالخطأ'));
    await act(async () => sure().click());
    const reason = section().querySelectorAll('select')[1] as HTMLSelectElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(reason, 'duplicate_payment'); reason.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(sure().checked).toBe(false);
    expect(button('اعكس الدفعة').disabled).toBe(true);
  });
});

describe('overdue table invoice id (QA على 02l)', () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    const fetch = vi.fn(async (u: string) => {
      const url = String(u);
      if (url.includes('/billing/overdue')) return json({ currency: 'USD', grace_days: 3, cutoff: '2026-11-27', invoices: [{ id: INV, family_id: FAM, due_date: '2026-11-20', total: 4000, allocated: 0, balance: 4000, currency: 'USD', marked: false, reference: 'INV-00000009' }] });
      if (url.includes('/billing/refund-setup')) return json({ enabled: false, requesters: [], pending: [] });
      return json({ families: [{ id: FAM, parent_name: 'أسرة وهمية' }], teachers: [], rows: [], next_cursor: null });
    });
    vi.stubGlobal('fetch', fetch);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  it('خلية رقم الفاتورة عليها class الاقتطاع وtitle بالرقم الكامل', async () => {
    await act(async () => root.render(<Corrections me={me} />));
    const cell = host.querySelector('.overdue-table .cell-id')!;
    expect(cell.textContent).toBe("فاتورة INV-00000009");
    // 0140 (أحمد 12:48 ص): الـtitle بيرجّع رقم الفاتورة الكامل (للاقتطاع) مش المعرّف الداخلي — المعرّف مايتعرضش للموظف.
    expect(cell.getAttribute('title')).toBe('INV-00000009');
    expect(cell.getAttribute('dir')).toBe('ltr');
  });
  it('390: جدول المتأخرات كروت مكدّسة (mobile-cards) وكل خلية عليها data-label — مفيش سكرول أفقي', async () => {
    await act(async () => root.render(<Corrections me={me} />));
    const wrap = host.querySelector('.overdue-table .screen-table-scroll');
    expect(wrap?.classList.contains('mobile-cards')).toBe(true);
    const labels = Array.from(host.querySelectorAll('.overdue-table tbody tr:first-child td')).map((td) => td.getAttribute('data-label'));
    expect(labels).toEqual(['الأسرة', 'الاستحقاق', 'الإجمالي', 'المسدد', 'المتبقي', 'الحالة', 'الفاتورة']);
  });
  it('Dot 39 item 4: «المسدد» يعرض قيمة غير صفرية لصف مسدد جزئيًا وصفرًا لصف غير مسدد، والمتبقي بجانبه', async () => {
    const INV2 = '01HZZZZZZZZZZZZZZZZZZ00002';
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      const url = String(u);
      if (url.includes('/billing/overdue')) return json({ currency: 'USD', grace_days: 3, cutoff: '2026-11-27', invoices: [
        { id: INV, family_id: FAM, due_date: '2026-11-20', total: 4000, allocated: 1500, balance: 2500, currency: 'USD', marked: false },
        { id: INV2, family_id: FAM, due_date: '2026-11-21', total: 3000, allocated: 0, balance: 3000, currency: 'USD', marked: true }] });
      if (url.includes('/billing/refund-setup')) return json({ enabled: false, requesters: [], pending: [] });
      return json({ families: [{ id: FAM, parent_name: 'أسرة وهمية' }], teachers: [], rows: [], next_cursor: null });
    }));
    await act(async () => root.render(<Corrections me={me} />));
    const rows = Array.from(host.querySelectorAll('.overdue-table tbody tr'));
    const cell = (r: Element, l: string) => r.querySelector('td[data-label="' + l + '"]')!.textContent!.replace(/[^0-90-9]/g, '');
    expect(rows).toHaveLength(2);
    expect(cell(rows[0], 'المسدد')).not.toBe(cell(rows[1], 'المسدد'));
    expect(cell(rows[0], 'المسدد')).not.toMatch(/^[00]+$/);
    expect(cell(rows[1], 'المسدد')).toMatch(/^[00]+$/);
  });
});
