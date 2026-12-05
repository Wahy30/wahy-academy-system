// QA-I15 option A: credit note screen and a refund from the note's credit, with real input events. Fictional data.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api';
import { Corrections } from '../../modules/billing/ui/Corrections';
const me: Me = { user: { id: 'fictional-owner', name: 'تجريبي', username: 'fake', role: 'owner', totp_enabled: true, mfa_required: true }, permissions: ['billing.read', 'billing.recordPayment', 'settings.manage', 'families.read', 'account.self'] };
const PAY = '01J00000000000000000000001', INV = '01J00000000000000000000009', FAM = '01J00000000000000000000008', ALLOC = '01J00000000000000000000007', LOT = '01J00000000000000000000005';
const NOTE_MINE = '01J00000000000000000000004', NOTE_OTHER = '01J00000000000000000000003';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const note = (id: string, by: string) => ({ id, amount: 3000, currency: 'USD', reason_code: 'service_cancelled', created_at: '2026-12-01T10:00:00.000Z', created_by: by, status: 'draft', debt_reduction: 0, credit_amount: 0 });
describe('credit notes and linked refund', () => {
  let host: HTMLDivElement, root: Root, fetch: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    fetch = vi.fn(async (u: string) => {
      const url = String(u);
      if (url.includes('/billing/invoices/' + INV + '/credit')) return json({ invoice: { id: INV, reference: 'INV/2026/00161', family_id: FAM, currency: 'USD', total: 12000, status: 'paid', settled: 12000, managed: true }, credited: 0, creditable: 12000, notes: [note(NOTE_MINE, 'user:fictional-owner'), note(NOTE_OTHER, 'user:fictional-admin')], reasons: ['correction', 'service_cancelled', 'other'] });
      if (url.includes('/billing/credit-notes')) return json({ credit_note_id: NOTE_MINE });
      if (url.includes('/allocations')) return json({ payment: { id: PAY, family_id: FAM, amount: 12000, currency: 'USD', paid_at: '2026-11-30T10:00:00.000Z', kind: 'payment', reversed: false, refunded: 0 }, allocations: [{ id: ALLOC, invoice_id: INV, amount: 12000 }] });
      if (url.includes('/billing/families/' + FAM + '/credit')) return json({ family_id: FAM, currency: 'USD', balance: 3000, lots: [{ id: LOT, source_type: 'credit_note', source_id: NOTE_OTHER, currency: 'USD', original_amount: 3000, balance: 3000, invoice_id: INV }] });
      if (url.includes('/billing/refund-approvals')) return json({ approval_id: '01J00000000000000000000002' });
      if (url.includes('/billing/overdue')) return json({ currency: 'USD', grace_days: 3, cutoff: '2026-11-27', invoices: [] });
      if (url.includes('/billing/refund-setup')) return json({ enabled: true, requesters: [{ id: 'fictional-admin', name: 'إدارة تجريبية', role: 'admin' }], pending: [] });
      return json({ families: [], teachers: [], rows: [], next_cursor: null });
    });
    vi.stubGlobal('fetch', fetch);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const setValue = (el: HTMLInputElement | HTMLSelectElement, v: string) => { const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v); el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); };
  const posted = (part: string) => fetch.mock.calls.filter(([u, i]) => String(u).includes(part) && (i as RequestInit | undefined)?.method === 'POST').map(([u, i]) => ({ url: String(u), body: JSON.parse(String((i as RequestInit).body)) }));
  const buttons = (sec: Element, text: string) => Array.from(sec.querySelectorAll('button')).filter((b) => b.textContent === text);
  it('loads an invoice, drafts a note, and only another person can confirm a draft', async () => {
    await act(async () => root.render(<Corrections me={me} />));
    const sec = host.querySelector('[aria-labelledby="credit-h"]')!;
    await act(async () => setValue(sec.querySelector<HTMLInputElement>('input[placeholder="INV/2026/00161"]')!, INV));
    await act(async () => buttons(sec, 'هات بيانات الفاتورة')[0]!.click());
    expect(sec.textContent).toContain('مسودة (مستني تأكيد)');
    // 0140 (أحمد 12:48 ص): بعد الجلب الخانة بتعرض رقم الفاتورة، والمعرّف الداخلي مبيظهرش في الشاشة.
    expect(sec.querySelector<HTMLInputElement>('input[placeholder="INV/2026/00161"]')!.value).toBe('INV/2026/00161');
    expect(sec.textContent).not.toContain(INV);
    const [mine, other] = buttons(sec, 'أكّد');
    expect(mine!.disabled).toBe(true); expect(other!.disabled).toBe(false);
    await act(async () => other!.click());
    expect(posted('/confirm').map((p) => p.url)).toEqual([expect.stringContaining('/billing/credit-notes/' + NOTE_OTHER + '/confirm')]);
    await act(async () => setValue(sec.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!, '30'));
    await act(async () => setValue(sec.querySelector<HTMLSelectElement>('select')!, 'service_cancelled'));
    await act(async () => buttons(sec, 'اعمل مسودة إشعار دائن')[0]!.click());
    expect(posted('/billing/credit-notes').filter((p) => p.url.endsWith('/billing/credit-notes'))[0]!.body).toMatchObject({ invoice_id: INV, amount: 3000, currency: 'USD', reason_code: 'service_cancelled' });
  });
  it('a refund approval from a credit lot sends the lot and the one allocation on that invoice', async () => {
    await act(async () => root.render(<Corrections me={me} />));
    const sec = host.querySelector('[aria-labelledby="refund-h"]')!;
    await act(async () => setValue(sec.querySelector<HTMLInputElement>('input[placeholder="PAY/2026/00001"]')!, PAY));
    await act(async () => buttons(sec, 'هات بيانات الدفعة')[0]!.click());
    // زر «موافقة جديدة» هو اللي بيولّد مفتاح الثبات صراحة (دوت round70 ثانيًا) — من غيره مفيش زر اعتماد، والضغط عليه بيفضي الحقول فبيتحصل قبل تعبئتها.
    expect(buttons(sec, 'وافق على المرتجع')).toHaveLength(0);
    await act(async () => buttons(sec, 'إعادة ضبط الموافقة')[0]!.click());
    const selects = sec.querySelectorAll<HTMLSelectElement>('select');
    await act(async () => setValue(selects[0]!, LOT));
    await act(async () => setValue(sec.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!, '40'));
    await act(async () => setValue(selects[2]!, 'fictional-admin'));
    expect(buttons(sec, 'وافق على المرتجع')[0]!.disabled).toBe(true); // 40 > lot balance 30
    await act(async () => setValue(sec.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!, '30'));
    await act(async () => buttons(sec, 'وافق على المرتجع')[0]!.click());
    const sent = posted('/billing/refund-approvals')[0]!.body;
    expect(sent).toMatchObject({ payment_id: PAY, amount: 3000, credit_lot_id: LOT, allocations: [{ allocation_id: ALLOC, amount: 3000 }], requester_user_id: 'fictional-admin' });
    expect(sent.idempotency_key).toBeTruthy();
    // بعد النجاح الكود ظاهر والإرسال مقفول، وموافقة تانية محتاجة «موافقة جديدة».
    expect(buttons(sec, 'وافق على المرتجع')).toHaveLength(0);
    expect(buttons(sec, 'إعادة ضبط الموافقة')).toHaveLength(1);
  });
});
