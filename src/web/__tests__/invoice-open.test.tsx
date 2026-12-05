// "فتح الفاتورة / صورة": the image model is built from the stored server record, and a draft gets a message instead of an image.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { buildStoredInvoiceModel } from '../../modules/billing/ui/invoice/invoice-image';
import { PACKAGE_LABELS } from '../../modules/subscriptions/keys';

const base = { id: '01JABCDEFGHJKMNPQRSTVW1234', period_start: '2026-11-01', period_end: '2026-12-01', due_date: '2026-11-05', currency: 'USD' as const, subtotal: 10000, discount_total: 1000, total: 9000, family_name: 'أسرة محمد', family_name_state: 'named',
  lines: [{ amount: 5000, discount_amount: 500, child_name: 'يوسف', package_key: 'm30_w2' }, { amount: 5000, discount_amount: 500, child_name: 'مريم', package_key: null }] };
let host: HTMLDivElement, root: Root;
afterEach(() => { act(() => root?.unmount()); host?.remove(); vi.restoreAllMocks(); vi.resetModules(); });

it('builds the image model from a stored invoice: names, package label, per-line discount, totals, no full id', () => {
  const m = buildStoredInvoiceModel(base, PACKAGE_LABELS, { lang: 'ar' });
  expect(m.family).toBe('أسرة محمد');
  expect(m.period).toBe('من \u20661\u2069 نوفمبر \u20662026\u2069 إلى \u206630\u2069 نوفمبر \u20662026\u2069');
  expect(buildStoredInvoiceModel(base, PACKAGE_LABELS).lines[0]!.sub).toBe('30 min × 2 per week');
  expect(m.lines.map(l => l.value)).toEqual(['45.00 USD', '45.00 USD']);
  expect(m.lines[0]).toMatchObject({ label: 'يوسف', sub: PACKAGE_LABELS.m30_w2, discount: '−5.00 USD' });
  expect(m.lines[1]!.sub).toBeUndefined();
  expect(m.totals.map(t => t.value)).toEqual(['100.00 USD', '−10.00 USD', '90.00 USD']);
  expect(JSON.stringify(m)).not.toContain(base.id);
});
it('refuses a stored invoice whose lines do not add up to its totals', () => {
  expect(() => buildStoredInvoiceModel({ ...base, total: 9100, discount_total: 900 }, PACKAGE_LABELS)).toThrow();
  expect(() => buildStoredInvoiceModel({ ...base, lines: [] }, PACKAGE_LABELS)).toThrow();
});
async function open(doc: unknown, canVoid = false, onEditDraft?: (familyId: string, draftId: string) => void, me: unknown = {}, voidImpl?: () => Promise<void>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.doMock('../../modules/billing/ui/client', async (orig) => ({ ...(await orig<object>()), invoiceDocument: async () => doc, canVoid: () => canVoid, ...(voidImpl ? { voidInvoice: voidImpl } : {}) }));
  vi.doMock('../../modules/billing/ui/invoice/invoice-image', async (orig) => ({ ...(await orig<object>()), renderInvoicePng: async () => new Blob(['x'], { type: 'image/png' }) }));
  HTMLDialogElement.prototype.showModal ||= function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close ||= function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  URL.createObjectURL ||= () => 'blob:x'; URL.revokeObjectURL ||= () => {};
  const { OpenInvoice } = await import('../../modules/billing/ui/invoice/OpenInvoice');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => { root.render(<OpenInvoice me={me as never} id={base.id} onClose={() => {}} onEditDraft={onEditDraft} />); });
  await act(async () => { await new Promise(r => setTimeout(r, 3300)); });
}
const btn = () => [...host.querySelectorAll('button')].find(b => b.textContent === 'حفظ ومشاركة الصورة') as HTMLButtonElement | undefined;
it('past issued invoice: shows the image and enables save/share', { timeout: 15000 }, async () => {
  await open({ invoice: { ...base, family_id: '01JFAMABCDEFGHJKMNPQRSTVWX', status: 'open' }, family_name: base.family_name, family_name_state: 'named', paid_amount: 0, credit_applied: 0, credit_note_reduction: 0, remaining: base.total, lines: base.lines.map(l => ({ ...l, subscription_id: 'S' })) });
  expect(btn()?.disabled).toBe(false);
  expect(host.querySelector('img[alt="معاينة صورة الفاتورة"]')).not.toBeNull();
});
it('issued invoice with unknown balance: export is blocked with a reason, never a zero balance', { timeout: 15000 }, async () => {
  await open({ invoice: { ...base, family_id: '01JFAMABCDEFGHJKMNPQRSTVWX', status: 'open' }, family_name: base.family_name, family_name_state: 'named', paid_amount: null, remaining: null, lines: base.lines.map(l => ({ ...l, subscription_id: 'S' })) });
  expect(btn()?.disabled).toBe(true);
  expect(host.querySelector('img[alt="معاينة صورة الفاتورة"]')).toBeNull();
  expect(host.textContent).toContain('رصيد الفاتورة مش متاح');
});
const docWith = (status: string, paid: number) => ({ invoice: { ...base, family_id: '01JFAMABCDEFGHJKMNPQRSTVWX', status }, family_name: base.family_name, family_name_state: 'named', paid_amount: paid, credit_applied: 0, credit_note_reduction: 0, remaining: base.total - paid, lines: base.lines.map(l => ({ ...l, subscription_id: 'S' })) });
it('image dialog: defaults to Arabic for Arabic staff (Gemini 126)', { timeout: 30000 }, async () => {
  await open(docWith('open', 0), true);
  const ar = [...host.querySelectorAll('button')].find(b => b.textContent === 'العربية') as HTMLButtonElement | undefined;
  const en = [...host.querySelectorAll('button')].find(b => b.textContent === 'English') as HTMLButtonElement | undefined;
  expect(ar?.getAttribute('aria-pressed')).toBe('true');
  expect(en?.getAttribute('aria-pressed')).toBe('false');
});
// قرار أحمد 3 Dec 2026 (رِلي المنسق 1:02 ص): النافذة دي للعرض والحفظ والمشاركة والإغلاق بس —
// الإلغاء والإرجاع لمسودة اتنقلوا لصف الفاتورة (InvoiceLifecycle).
it('image dialog: no void or return controls', { timeout: 30000 }, async () => {
  await open(docWith('open', 0), true);
  const labels = [...host.querySelectorAll('button')].map(b => b.textContent);
  expect(labels).not.toContain('إلغاء الفاتورة');
  expect(labels).not.toContain('إرجاع لمسودة');
  expect(host.querySelector('[role="group"][aria-label="إلغاء الفاتورة"]')).toBeNull();
  expect(labels).toContain('حفظ ومشاركة الصورة');
  expect(labels).toContain('إغلاق');
});
