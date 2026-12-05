// Account catalog screen (master plan M6): owner only, add with a valid code, switch off with the version stamp.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me, Role } from '../api';
import { canOpenPage } from '../access';
import { LedgerAccounts, validCode } from '../../modules/billing/ui/LedgerAccounts';
const me = (role: Role): Me => ({ user: { id: 'fictional-' + role, name: 'تجريبي', username: 'fake', role, totp_enabled: true, mfa_required: true }, permissions: ['billing.read', 'billing.recordPayment', 'account.self'] });
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
const acct = { account_id: 'a1', code: 'cash', label: 'كاش', account_type: 'asset', active: true, updated_at: '2026-12-01T10:00:00.000Z' };
describe('ledger accounts screen', () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  it('codes are lowercase letters, digits and underscore only; only the owner opens the page', () => {
    expect(validCode('vodafone_cash')).toBe(true); for (const v of ['', 'Cash', 'a b', 'x-y', 'ا']) expect(validCode(v)).toBe(false);
    expect(canOpenPage(me('owner'), 'ledgerAccounts')).toBe(true);
    // قرار 5 ديسمبر 2026 (تصويت 4-0): المحاسب يقرأ الدليل، والإدارة وباقي الأدوار لسه مقفولة.
    expect(canOpenPage(me('accountant'), 'ledgerAccounts')).toBe(true);
    for (const r of ['admin', 'sales', 'teacher', 'coordinator'] as const) expect(canOpenPage(me(r), 'ledgerAccounts')).toBe(false);
  });
  it('shows nothing to an admin and lets the owner switch an account off using its version stamp', async () => {
    const fetch = vi.fn(async (_u: string, init?: RequestInit) => init?.method === 'POST' ? json({ account_id: 'a1' }) : json({ accounts: [acct] })); vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<LedgerAccounts me={me('admin')} />));
    expect(host.querySelector('table')).toBeNull(); expect(fetch).not.toHaveBeenCalled();
    act(() => root.unmount()); root = createRoot(host);
    await act(async () => root.render(<LedgerAccounts me={me('owner')} />));
    expect(host.textContent).toContain('كاش');
    const btn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'إيقاف') as HTMLButtonElement;
    await act(async () => btn.click());
    const post = fetch.mock.calls.find((c) => c[1]?.method === 'POST')!;
    expect(post[0]).toBe('/api/billing/ledger/accounts/a1'); expect(JSON.parse(String(post[1]!.body))).toEqual({ label: 'كاش', active: false, expected_updated_at: acct.updated_at });
  });

  it('header says الرقم, rows keep the number order from the server, and search matches number or name', async () => {
    const rows = [
      { account_id: 'a1', code: 'cash', number: '1010', label: 'كاش', account_type: 'asset', active: true, updated_at: 'x' },
      { account_id: 'a2', code: 'receivable', number: '1040', label: 'مدينو الرسوم الدراسية (الأسر)', account_type: 'asset', active: true, updated_at: 'x' },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => json({ accounts: rows })));
    await act(async () => root.render(<LedgerAccounts me={me('owner')} />));
    expect([...host.querySelectorAll('th')].map((t) => t.textContent)).toContain('الرقم');
    expect([...host.querySelectorAll('tbody tr')].map((tr) => tr.textContent)).toEqual([expect.stringContaining('1010'), expect.stringContaining('1040')]);
    const search = host.querySelector('input[type="search"]') as HTMLInputElement;
    const setValue = (v: string) => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(search, v); };
    await act(async () => { setValue('1040'); search.dispatchEvent(new Event('input', { bubbles: true })); });
    expect([...host.querySelectorAll('tbody tr')].length).toBe(1);
    expect(host.querySelector('tbody')!.textContent).toContain('مدينو الرسوم');
    await act(async () => { setValue('كاش'); search.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(host.querySelector('tbody')!.textContent).toContain('1010');
    // الاسم من الداتا: كود معروف من غير خريطة واجهة، فالبحث بيستخدم الاسم المخزّن.
    await act(async () => { setValue('النقدية'); search.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(host.querySelector('tbody')!.textContent).toBe('');
  });

  it('بند ٦ و٧: المسافة بتتشال من خانة الرقم، والزر بيفضل مقفول بسبب مكتوب', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ accounts: [acct] })));
    await act(async () => root.render(<LedgerAccounts me={me('owner')} />));
    const numIn = host.querySelector('input[inputmode="numeric"]') as HTMLInputElement;
    const codeIn = [...host.querySelectorAll('input[dir="ltr"]')][1] as HTMLInputElement;
    const nameIn = host.querySelector('input[maxlength="120"]') as HTMLInputElement;
    const set = (el: HTMLInputElement, v: string) => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
    const addBtn = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'إضافة') as HTMLButtonElement;
    expect(addBtn().disabled).toBe(true);
    expect(host.textContent).toContain('الكود الداخلي لازم حروف إنجليزي صغيرة');
    await act(async () => set(codeIn, 'wallet_test'));
    expect(host.textContent).toContain('الرقم لازم ٤ أرقام إنجليزي بالظبط.');
    await act(async () => set(numIn, '2040 '));
    expect(numIn.value).toBe('2040');
    await act(async () => set(nameIn, 'محفظة تجريبية'));
    expect(addBtn().disabled).toBe(false);
    expect(host.textContent).not.toContain('الزر مقفول');
    await act(async () => set(numIn, '204'));
    expect(addBtn().disabled).toBe(true);
    expect(host.textContent).toContain('الرقم لازم ٤ أرقام إنجليزي بالظبط.');
  });
});
