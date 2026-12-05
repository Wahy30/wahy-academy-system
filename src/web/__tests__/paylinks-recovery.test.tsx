// QA (DEF-1/3/4): إلغاء لينك الدفع بيبعت جسم فاضي، اللينك العالق ليه إعادة محاولة وإنهاء يدوي بسبب،
// والقسم مابيختفيش بصمت وهو بيتحمّل أو لما الطلب يفشل.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api';
import { FamilyPayLinks } from '../../modules/paylinks/ui/FamilyPayLinks';

const me = (role: 'owner' | 'admin' | 'sales'): Me => ({ user: { id: 'fictional-' + role, name: 'تجريبي', username: 'fake', role, totp_enabled: true, mfa_required: true }, permissions: ['billing.recordPayment'] });
const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });
const LINK_ID = '01QAQAQAQAQAQAQAQAQAQAQAQA', FAMILY_ID = '01QAQAQAQAQAQAQAQAQAQAQAA', FAMILY_B = '01QAQAQAQAQAQAQAQAQAQAQAC', FAMILY_C = '01QAQAQAQAQAQAQAQAQAQAQAD';
const link = (over: Record<string, unknown> = {}) => ({ id: LINK_ID, invoice_id: '01QAQAQAQAQAQAQAQAQAQAQAB', amount: 12000, currency: 'USD', status: 'cancelling', url: 'https://www.sandbox.paypal.com/invoice/p/#INV2-X', error: 'cancelled_by_staff', expires_at: '2027-01-31T00:00:00.000Z', paid_at: null, created_at: '2026-12-01T00:00:00.000Z', ...over });
const view = (links: unknown[], enabled = true) => ({ enabled, links, invoices: [] });
const button = (host: HTMLElement, label: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);

describe('family pay links recovery', () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  const set = (el: HTMLInputElement, v: string) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };

  it('DEF-1: «إلغاء» بيبعت جسم فاضي {} مش طلب من غير جسم', async () => {
    const fetch = vi.fn(async (_u: string, init?: RequestInit) => init?.method === 'POST' ? json({ id: LINK_ID, status: 'cancelling' }, 202) : json(view([link({ status: 'open', error: null })])));
    vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<FamilyPayLinks me={me('owner')} familyId={FAMILY_ID} />));
    await act(async () => button(host, 'إلغاء')!.click());
    const post = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(post[0]).toBe('/api/paylinks/' + LINK_ID + '/cancel');
    expect(String(post[1]!.body)).toBe('{}');
  });

  it('DEF-4: اللينك العالق بيعرض إعادة محاولة وإنهاء يدوي بسبب إجباري، والسبب بيتبعت للسيرفر', async () => {
    const fetch = vi.fn(async (_u: string, init?: RequestInit) => init?.method === 'POST' ? json({ id: LINK_ID, status: 'external' }) : json(view([link()])));
    vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(<FamilyPayLinks me={me('admin')} familyId={FAMILY_ID} />));
    expect(host.textContent).toContain('إعادة محاولة الإلغاء');
    await act(async () => button(host, 'إعادة محاولة الإلغاء')!.click());
    expect(fetch.mock.calls.find(([, i]) => i?.method === 'POST')![0]).toBe('/api/paylinks/' + LINK_ID + '/cancel');
    // الإنهاء اليدوي: شرح إن PayPal ممكن يكون لسه شغال + سبب مكتوب قبل ما يتفتح الزرار
    await act(async () => button(host, 'إنهاء يدوي')!.click());
    expect(host.textContent).toContain('مفيش تأكيد إن PayPal ألغاه');
    const submit = button(host, 'اقفل الرابط')!;
    expect(submit.disabled).toBe(true);
    const reason = host.querySelector('form input') as HTMLInputElement;
    await act(async () => set(reason, 'اتأكدت من PayPal إنه مش شغال'));
    expect(button(host, 'اقفل الرابط')!.disabled).toBe(false);
    await act(async () => button(host, 'اقفل الرابط')!.click());
    const post = fetch.mock.calls.filter(([, i]) => i?.method === 'POST').at(-1)!;
    expect(post[0]).toBe('/api/paylinks/' + LINK_ID + '/force-close');
    expect(JSON.parse(String(post[1]!.body))).toEqual({ reason: 'اتأكدت من PayPal إنه مش شغال' });
  });

  it('الإنهاء اليدوي للمالك والإدارة بس — المبيعات مابيشوفهوش', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(view([link()]))));
    await act(async () => root.render(<FamilyPayLinks me={me('sales')} familyId={FAMILY_ID} />));
    expect(button(host, 'إنهاء يدوي')).toBeUndefined();
    expect(button(host, 'إعادة محاولة الإلغاء')).toBeDefined();
  });

  it('القسم مابيختفيش بصمت: بيتحمّل، وبيفشل برسالة وإعادة محاولة، وبيقفل ربط PayPal برسالة واضحة', async () => {
    let resolve!: (r: Response) => void;
    const slow = new Promise<Response>((res) => { resolve = res; });
    vi.stubGlobal('fetch', vi.fn(() => slow));
    await act(async () => root.render(<FamilyPayLinks me={me('owner')} familyId={FAMILY_ID} />));
    expect(host.textContent).toContain('روابط الدفع');
    expect(host.textContent).toContain('بيتحمّل…');
    await act(async () => resolve(json(view([]))));
    expect(host.textContent).not.toContain('بيتحمّل…');
    // فشل الطلب: رسالة ظاهرة وزرار إعادة محاولة، مش قسم مختفي
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { code: 'internal', message: 'boom' } }, 500)));
    await act(async () => root.render(<FamilyPayLinks me={me('owner')} familyId={FAMILY_B} />));
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(button(host, 'حاول تاني')).toBeDefined();
    // الربط مش متظبط: القسم بيفضل ظاهر برسالة، بدل ما يختفي من الكارت
    vi.stubGlobal('fetch', vi.fn(async () => json(view([], false))));
    await act(async () => root.render(<FamilyPayLinks me={me('owner')} familyId={FAMILY_C} />));
    expect(host.textContent).toContain('ربط PayPal مش متظبط');
  });
});
