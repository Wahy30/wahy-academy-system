// Exchange rate screen (master plan M5): access, exact rate scaling, owner-only form, separate currencies.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me, Role } from '../api';
import { canOpenPage } from '../access';
import { ExchangeRates, scaleRate, showRate } from '../../modules/billing/ui/ExchangeRates';
const me = (role: Role): Me => ({ user: { id: 'fictional-' + role, name: 'تجريبي', username: 'fake', role, totp_enabled: true, mfa_required: true }, permissions: ['billing.read', 'billing.recordPayment', 'account.self'] });
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
const rate = { id: 'r1', from_currency: 'USD', to_currency: 'EGP', effective_date: '2026-12-01', rate_scaled: 51_250_000, rate_scale: 1_000_000, created_by: 'user:x', created_at: '2026-12-01T10:00:00.000Z' };
describe('exchange rate screen', () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  it('scales rates exactly and rejects bad text', () => {
    expect(scaleRate('51.25')).toBe(51_250_000); expect(scaleRate('0.000001')).toBe(1); expect(scaleRate('50')).toBe(50_000_000);
    for (const t of ['', '0', '0.0', '-1', '1.2345678', 'abc', '1e3', '1,5']) expect(scaleRate(t)).toBeNull();
    expect(showRate(51_250_000, 1_000_000)).toBe('51.25'); expect(showRate(50_000_000, 1_000_000)).toBe('50.0'); expect(showRate(1, 1_000_000)).toBe('0.000001');
  });
  it('only owner and accountant can open the page', () => {
    expect(canOpenPage(me('owner'), 'exchangeRates')).toBe(true);
    // قرار 5 ديسمبر 2026 (تصويت 4-0): المحاسب يقرأ أسعار الصرف كمان، وباقي الأدوار مخفية — والإدارة منها.
    expect(canOpenPage(me('accountant'), 'exchangeRates')).toBe(true);
    for (const r of ['admin', 'sales', 'teacher', 'coordinator'] as const) expect(canOpenPage(me(r), 'exchangeRates')).toBe(false);
  });
  it('lists rates for the accountant without a form, owner gets the form and saves with a key', async () => {
    const fetch = vi.fn(async (_u: string, init?: RequestInit) => init?.method === 'POST' ? json({ ...rate }) : json({ rates: [rate] })); vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<ExchangeRates me={me('accountant')} />));
    expect(host.textContent).toContain('1 USD = 51.25 EGP'); expect(host.querySelector('[aria-label="تسجيل سعر"]')).toBeNull();
    act(() => root.unmount()); root = createRoot(host);
    await act(async () => root.render(<ExchangeRates me={me('owner')} />));
    const input = host.querySelector('input[placeholder="51.25"]') as HTMLInputElement, refInput = host.querySelector('input[placeholder="مثال: نشرة البنك المركزي"]') as HTMLInputElement, btn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'تسجيل') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    const setVal = (el: HTMLInputElement, v: string) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
    await act(async () => { setVal(input, '51.5'); });
    expect(btn.disabled).toBe(true); // t21: the reference is required too
    await act(async () => { setVal(refInput, 'نشرة البنك المركزي 2 ديسمبر'); });
    await act(async () => btn.click());
    const post = fetch.mock.calls.find((c) => c[1]?.method === 'POST')!, body = JSON.parse(String(post[1]!.body));
    expect(post[0]).toBe('/api/billing/exchange-rates'); expect(body).toMatchObject({ from_currency: 'USD', to_currency: 'EGP', rate_scaled: 51_500_000, source: 'manual_cbe', reference: 'نشرة البنك المركزي 2 ديسمبر', confirm_large_change: false }); expect(typeof body.idempotency_key).toBe('string');
  });
  it('تدقيق 30 M1: قفزة فوق 3% بتطلب تأكيد صريح من المالك قبل إعادة التسجيل', async () => {
    const conflict = new Response(JSON.stringify({ error: { code: 'conflict', message: 'rate differs from the last rate by more than 3%: explicit confirmation required' } }), { status: 409, headers: { 'content-type': 'application/json' } });
    let calls = 0;
    const fetch = vi.fn(async (_u: string, init?: RequestInit) => init?.method === 'POST' ? (calls++ === 0 ? conflict : json({ ...rate })) : json({ rates: [rate] })); vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<ExchangeRates me={me('owner')} />));
    const input = host.querySelector('input[placeholder="51.25"]') as HTMLInputElement, refInput = host.querySelector('input[placeholder="مثال: نشرة البنك المركزي"]') as HTMLInputElement, btn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'تسجيل') as HTMLButtonElement;
    const setVal = (el: HTMLInputElement, v: string) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
    await act(async () => { setVal(input, '55'); setVal(refInput, 'نشرة البنك المركزي'); });
    expect(host.querySelector('input[type="checkbox"]')).toBeNull(); // مفيش خانة تأكيد قبل الرفض
    await act(async () => btn.click());
    expect(host.textContent).toContain('أكتر من 3%');
    const box = host.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(box).not.toBeNull();
    await act(async () => { box.click(); });
    await act(async () => btn.click());
    const posts = fetch.mock.calls.filter((c) => c[1]?.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(JSON.parse(String(posts[0]![1]!.body)).confirm_large_change).toBe(false);
    expect(JSON.parse(String(posts[1]![1]!.body)).confirm_large_change).toBe(true);
    expect(host.textContent).toContain('السعر اتسجل.');
  });
});
