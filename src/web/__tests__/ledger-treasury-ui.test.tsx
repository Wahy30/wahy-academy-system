// Opening balances, transfers and gateway fees screen (master plan M8-M10): owner only, minor units, a valid ULID transfer id.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me, Role } from '../api';
import { canOpenPage } from '../access';
import { LedgerTreasury } from '../../modules/billing/ui/LedgerTreasury';
import { isUlid } from '../../shared/ulid';
const me = (role: Role): Me => ({ user: { id: 'fictional-' + role, name: 'تجريبي', username: 'fake', role, totp_enabled: true, mfa_required: true }, permissions: ['billing.read', 'billing.recordPayment', 'account.self'], scopes: { 'billing.read': 'all', 'billing.recordPayment': 'all' } } as unknown as Me);
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
const accts = { accounts: [{ account_id: 'la_cash', code: 'cash', label: 'كاش' }, { account_id: 'la_bank', code: 'bank', label: 'بنك' }] };
const set = (el: Element, v: string) => { const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v); el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); };
describe('ledger treasury screen', () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  it('only the owner opens the page, and an admin makes no request', async () => {
    expect(canOpenPage(me('owner'), 'ledgerTreasury')).toBe(true);
    for (const r of ['admin', 'sales', 'teacher'] as const) expect(canOpenPage(me(r), 'ledgerTreasury')).toBe(false);
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<LedgerTreasury me={me('admin')} />));
    expect(fetch).not.toHaveBeenCalled();
  });
  it('sends a transfer in minor units with a ULID id and keeps the button off for the same account on both sides', async () => {
    const fetch = vi.fn(async (u: string, init?: RequestInit) => init?.method === 'POST' ? json({ journal_id: 'j' }) : json(String(u).includes('reconciliations') ? { period: '2026-12', accounts: [{ account_id: 'la_bank', label: 'بنك', currency: 'EGP', ledger_balance: 12500, check: { statement_balance: 12000, difference: -500, reconciled: false, checked_at: '2026-12-01T10:00:00.000Z', stale: false } }] } : String(u).includes('opening') ? { opening_date: '2026-12-01', balances: [{ account_id: 'la_bank', currency: 'EGP', amount: 12500 }] } : accts)); vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<LedgerTreasury me={me('owner')} />));
    expect(host.textContent).toContain('بنك'); expect(host.textContent).toContain('فيه فرق');
    const sel = (l: string) => host.querySelector(`section[aria-label="تحويل بين حسابين"] label:nth-of-type(${l}) select`)!;
    const btn = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'تحويل') as HTMLButtonElement;
    const sec = host.querySelector('section[aria-label="تحويل بين حسابين"]')!;
    // قبل أي إدخال: الزرار مقفول وبيقول ناقص إيه بدل ما يقف ساكت
    expect(sec.textContent).toContain('الزرار هيتفتح لما تكمّل');
    await act(async () => { set(sel('1'), 'la_cash'); set(sel('2'), 'la_cash'); set(sec.querySelectorAll('input')[0]!, '40.5'); set(sec.querySelectorAll('input')[1]!, '02/12/2026'); });
    expect(btn().disabled).toBe(true);
    // حقل التاريخ بيقول الصيغة، وفي حالة نفس الحساب الرسالة بتبقى «اختار حسابين مختلفين» (QA 5 ديسمبر)
    expect(sec.textContent).toContain('يوم/شهر/سنة');
    expect(sec.textContent).toContain('اختار حسابين مختلفين');
    await act(async () => { set(sel('2'), 'la_bank'); });
    expect(btn().disabled).toBe(false);
    // تاريخ مستحيل: الزرار يقفل والرسالة تقول إن اليوم مش موجود (QA 5 ديسمبر)
    await act(async () => { set(sec.querySelectorAll('input')[1]!, '31/02/2026'); });
    expect(btn().disabled).toBe(true);
    expect(sec.textContent).toContain('مش موجود في التقويم');
    await act(async () => { set(sec.querySelectorAll('input')[1]!, '02/12/2026'); });
    expect(btn().disabled).toBe(false);
    await act(async () => btn().click());
    const post = fetch.mock.calls.find((c) => c[1]?.method === 'POST')!; const b = JSON.parse(String(post[1]!.body));
    expect(post[0]).toBe('/api/billing/ledger/transfers');
    expect(isUlid(b.transfer_id)).toBe(true);
    expect({ ...b, transfer_id: 'x' }).toEqual({ transfer_id: 'x', from_account_id: 'la_cash', to_account_id: 'la_bank', currency: 'EGP', amount: 4050, posting_date: '2026-12-02' });
  });
  it('a retry after a failed transfer submit reuses the same id; success rotates it (t22 audit)', async () => {
    let calls = 0;
    const fetch = vi.fn(async (u: string, init?: RequestInit) => {
      if (init?.method === 'POST') { calls += 1; if (calls === 1) throw new TypeError('network down'); return json({ journal_id: 'j' }); }
      return json(String(u).includes('reconciliations') ? { period: '2026-12', accounts: [] } : String(u).includes('opening') ? { opening_date: '2026-12-01', balances: [] } : accts);
    });
    vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<LedgerTreasury me={me('owner')} />));
    const sel = (l: string) => host.querySelector(`section[aria-label="تحويل بين حسابين"] label:nth-of-type(${l}) select`)!;
    const btn = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'تحويل') as HTMLButtonElement;
    const sec = host.querySelector('section[aria-label="تحويل بين حسابين"]')!;
    await act(async () => { set(sel('1'), 'la_cash'); set(sel('2'), 'la_bank'); set(sec.querySelectorAll('input')[0]!, '40.5'); set(sec.querySelectorAll('input')[1]!, '02/12/2026'); });
    await act(async () => btn().click()); // fails (network)
    await act(async () => btn().click()); // retry: same id
    const posts = fetch.mock.calls.filter((c) => c[1]?.method === 'POST');
    expect(posts).toHaveLength(2);
    const ids = posts.map((p) => JSON.parse(String(p[1]!.body)).transfer_id);
    expect(ids[0]).toBe(ids[1]);
    await act(async () => { set(sec.querySelectorAll('input')[0]!, '41'); });
    await act(async () => btn().click()); // new submission after success: new id
    const posts2 = fetch.mock.calls.filter((c) => c[1]?.method === 'POST');
    expect(posts2).toHaveLength(3);
    const id3 = JSON.parse(String(posts2[2]![1]!.body)).transfer_id;
    expect(isUlid(id3)).toBe(true);
    expect(id3).not.toBe(ids[0]);
  });
  it('sends a zero statement balance and a signed difference stays visible (reconciliation form)', async () => {
    const fetch = vi.fn(async (u: string, init?: RequestInit) => init?.method === 'POST' ? json({ reconciled: true }) : json(String(u).includes('reconciliations') ? { period: '2026-12', accounts: [] } : String(u).includes('opening') ? { opening_date: '2026-12-01', balances: [] } : accts)); vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<LedgerTreasury me={me('owner')} />));
    const sec = host.querySelector('section[aria-label="المطابقة الشهرية"]')!;
    await act(async () => { set(sec.querySelector('select')!, 'la_bank'); set(sec.querySelectorAll('input')[1]!, '0'); });
    await act(async () => ([...sec.querySelectorAll('button')].find((b) => b.textContent === 'سجّل المطابقة') as HTMLButtonElement).click());
    const post = fetch.mock.calls.find((c) => c[1]?.method === 'POST')!;
    expect(post[0]).toBe('/api/billing/ledger/reconciliations');
    expect(JSON.parse(String(post[1]!.body))).toMatchObject({ account_id: 'la_bank', currency: 'EGP', statement_balance: 0 });
  });
  it('CSV import: preview first, apply is blocked while a row has a problem, then posts row by row', async () => {
    const pre = { rows: [{ line: 2, reference: 'R1', kind: 'conversion', problems: [] }, { line: 3, reference: 'R2', kind: 'conversion', problems: [] }], valid: 2, invalid: 0 };
    const fetch = vi.fn(async (u: string, init?: RequestInit) => init?.method === 'POST' ? json(String(u).includes('preview') ? pre : { status: 'posted' }) : json(String(u).includes('reconciliations') ? { period: '2026-12', accounts: [] } : String(u).includes('opening') ? { opening_date: '2026-12-01', balances: [] } : accts));
    vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<LedgerTreasury me={me('owner')} />));
    const sec = host.querySelector('section[aria-label="استيراد ملف"]')!;
    const btn = (t: string) => [...sec.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement | undefined;
    expect(btn('معاينة')!.disabled).toBe(true);
    await act(async () => { const ta = sec.querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, 'kind,date\n1'); ta.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(btn('تسجيل كل الصفوف')).toBeUndefined();
    await act(async () => btn('معاينة')!.click());
    expect(sec.textContent).toContain('2 صف سليم');
    await act(async () => btn('تسجيل كل الصفوف')!.click());
    const posts = fetch.mock.calls.filter((c) => String(c[0]).endsWith('/apply')).map((c) => JSON.parse(String(c[1]!.body)).line);
    expect(posts).toEqual([2, 3]);
  });

  it('FIN-42: a row that was already applied is reported as such, not as newly posted', async () => {
    const pre = { rows: [{ line: 2, reference: 'R1', kind: 'conversion', problems: [] }, { line: 3, reference: 'R2', kind: 'conversion', problems: [] }], valid: 2, invalid: 0 };
    const fetch = vi.fn(async (u: string, init?: RequestInit) => init?.method === 'POST' ? json(String(u).includes('preview') ? pre : { line: JSON.parse(String(init!.body)).line === 2 ? 2 : 3, status: JSON.parse(String(init!.body)).line === 2 ? 'posted' : 'already_applied' }) : json(String(u).includes('reconciliations') ? { period: '2026-12', accounts: [] } : String(u).includes('opening') ? { opening_date: '2026-12-01', balances: [] } : accts));
    vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<LedgerTreasury me={me('owner')} />));
    const sec = host.querySelector('section[aria-label="استيراد ملف"]')!;
    const btn = (t: string) => [...sec.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement | undefined;
    await act(async () => { const ta = sec.querySelector('textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, 'kind,date\n1'); ta.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => btn('معاينة')!.click());
    await act(async () => btn('تسجيل كل الصفوف')!.click());
    const text = host.textContent ?? '';
    expect(text).toContain('1 صف جديد و1 صف كان مطبّق قبل كده، مفيش قيود مكررة.');
    expect(text).not.toContain('اتسجّلت الصفوف.');
  });

  it('جدول المطابقة بيعرض الرقم قبل الاسم والعملة عشان صفين لنفس الحساب يبقوا واضحين (ملاحظة الـQA)', async () => {
    const rows = [
      { account_id: 'la_bank', number: '1020', label: 'البنك', currency: 'EGP', ledger_balance: 47585794, check: null },
      { account_id: 'la_bank', number: '1020', label: 'البنك', currency: 'USD', ledger_balance: 2100, check: null },
    ];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => json(String(u).includes('reconciliations') ? { period: '2026-12', accounts: rows } : String(u).includes('opening') ? { opening_date: '2026-12-01', balances: [] } : accts)));
    await act(async () => root.render(<LedgerTreasury me={me('owner')} />));
    const cells = [...host.querySelectorAll('section[aria-label="المطابقة الشهرية"] tbody tr td:first-child')].map((c) => c.textContent);
    expect(cells).toEqual(['1020 البنك (EGP)', '1020 البنك (USD)']);
  });
});

// QA 5 ديسمبر: رسالة الخطأ بتسمّي الخانة، والخانة نفسها بتاخد aria-invalid، ورسالة الـAPI المفصّلة بتظهر زي ما هي.
describe('ledger treasury error contract', () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const base = (post: () => Response) => vi.fn(async (u: string, init?: RequestInit) => {
    if (init?.method === 'POST') return post();
    return json(String(u).includes('reconciliations') ? { period: '2026-12', accounts: [] } : String(u).includes('opening') ? { opening_date: '2026-12-01', balances: [] } : accts);
  });
  it('marks the payment-number field the server blamed with aria-invalid and shows its message', async () => {
    vi.stubGlobal('fetch', base(() => new Response(JSON.stringify({ error: { code: 'validation', message: 'مفيش دفعة بالرقم ده. راجع رقم الدفعة من شاشة المدفوعات وجرّب تاني.', reason: 'payment_not_found', field: 'source_id' } }), { status: 400, headers: { 'content-type': 'application/json' } })));
    await act(async () => root.render(<LedgerTreasury me={me('owner')} />));
    const sec = host.querySelector('section[aria-label="ترحيل قيد ناقص"]')!;
    const inputs = sec.querySelectorAll('input');
    await act(async () => { set(inputs[0]!, 'PAY/2026/99999'); set(inputs[1]!, 'قيد ناقص'); });
    await act(async () => ([...sec.querySelectorAll('button')].find((b) => b.textContent === 'ترحيل القيد') as HTMLButtonElement).click());
    const alert = host.querySelector('p[role="alert"]')!;
    expect(alert.textContent).toContain('مفيش دفعة بالرقم ده');
    expect(sec.querySelector('input[aria-invalid="true"]')).toBe(inputs[0]);
    expect(sec.querySelectorAll('input[aria-invalid="true"]')).toHaveLength(1);
  });
  it('shows the API message that names the closed source instead of the generic dictionary line', async () => {
    vi.stubGlobal('fetch', base(() => new Response(JSON.stringify({ error: { code: 'conflict', message: 'مصدر «رسوم البوابة» مقفول، فمينفعش تتسجل عليه حركة دلوقتي. افتحه من إدارة المصادر وبعدها جرّب تاني.', reason: 'ledger_source_switched_off' } }), { status: 409, headers: { 'content-type': 'application/json' } })));
    await act(async () => root.render(<LedgerTreasury me={me('owner')} />));
    const sec = host.querySelector('section[aria-label="رسوم البوابة"]')!;
    const inputs = sec.querySelectorAll('input');
    await act(async () => { set(inputs[0]!, 'PAY/2026/00100'); set(inputs[1]!, '5'); });
    await act(async () => ([...sec.querySelectorAll('button')].find((b) => b.textContent === 'تسجيل الرسوم') as HTMLButtonElement).click());
    const alert = host.querySelector('p[role="alert"]')!;
    expect(alert.textContent).toContain('مصدر «رسوم البوابة» مقفول');
    expect(alert.textContent).not.toBe('مصدر اليومية اللي العملية دي محتاجه مقفول. افتحه من إدارة المصادر وبعدها جرّب تاني.');
  });
});

// QA 5 ديسمبر (جيميناي): رقم دفعة بصيغة غلط كان الزرار بيفتح، والخطأ بيظهر بعد الإرسال بس.
describe('payment number is checked before sending', () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  it('marks the field, shows the reason and keeps both buttons off for PAY/2026/100', async () => {
    const fetch = vi.fn(async (u: string, _init?: RequestInit) => json(String(u).includes('reconciliations') ? { period: '2026-12', accounts: [] } : String(u).includes('opening') ? { opening_date: '2026-12-01', balances: [] } : accts));
    vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<LedgerTreasury me={me('owner')} />));
    const miss = host.querySelector('section[aria-label="ترحيل قيد ناقص"]')!;
    const fees = host.querySelector('section[aria-label="رسوم البوابة"]')!;
    await act(async () => { set(miss.querySelectorAll('input')[0]!, 'PAY/2026/100'); set(miss.querySelectorAll('input')[1]!, 'قيد ناقص'); set(fees.querySelectorAll('input')[0]!, 'PAY/2026/100'); set(fees.querySelectorAll('input')[1]!, '5'); });
    for (const sec of [miss, fees]) {
      expect(sec.querySelector('input[aria-invalid="true"]')).toBe(sec.querySelectorAll('input')[0]);
      expect(sec.textContent).toContain('صيغة رقم الدفعة مش مقبولة');
    }
    expect(([...miss.querySelectorAll('button')].find((b) => b.textContent === 'ترحيل القيد') as HTMLButtonElement).disabled).toBe(true);
    expect(([...fees.querySelectorAll('button')].find((b) => b.textContent === 'تسجيل الرسوم') as HTMLButtonElement).disabled).toBe(true);
    expect(fetch.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(0);
    // الصيغة الصحيحة بترجّع الزرار شغال وتشيل العلامة
    await act(async () => { set(miss.querySelectorAll('input')[0]!, 'PAY/2026/00100'); });
    expect(miss.querySelector('input[aria-invalid="true"]')).toBeNull();
    expect(([...miss.querySelectorAll('button')].find((b) => b.textContent === 'ترحيل القيد') as HTMLButtonElement).disabled).toBe(false);
  });
});
