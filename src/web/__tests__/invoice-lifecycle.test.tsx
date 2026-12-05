// قرار أحمد 4 Dec 2026 (رِلي المنسق 2:43 ص، بند 7): مسار «إلغاء الفاتورة» المباشر اتشال من الواجهة نهائيًا؛
// النافذة دي بقت «إرجاع لمسودة» بس، والدفعات بتتعكس من «المدينون المتأخرون» الأول.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const base = { id: '01JABCDEFGHJKMNPQRSTVW1234', period_start: '2026-11-01', period_end: '2026-12-01', due_date: '2026-11-05', currency: 'USD' as const, subtotal: 10000, discount_total: 1000, total: 9000, family_name: 'أسرة محمد', reference: 'INV/2026/00161',
  lines: [{ amount: 5000, discount_amount: 500, child_name: 'يوسف', package_key: 'm30_w2' }, { amount: 5000, discount_amount: 500, child_name: 'مريم', package_key: null }] };
const FAM = '01JFAMABCDEFGHJKMNPQRSTVWX';
let host: HTMLDivElement, root: Root;
afterEach(() => { act(() => root?.unmount()); host?.remove(); vi.restoreAllMocks(); vi.resetModules(); });
const docWith = (status: string, paid: number, extra: Record<string, unknown> = {}) => ({ invoice: { ...base, family_id: FAM, status }, family_name: base.family_name, paid_amount: paid, credit_applied: 0, credit_note_reduction: 0, remaining: base.total - paid, lines: base.lines.map(l => ({ ...l, subscription_id: 'S' })), ...extra });
type Over = { doc?: unknown; role?: string; permissions?: string[]; voidImpl?: () => Promise<void>; retImpl?: (me: unknown, id: string, reason: string) => Promise<{ invoice_id: string; draft_id: string; replay: boolean }>; onEditDraft?: (familyId: string, draftId: string) => void; onChanged?: () => void };
async function open(o: Over = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.doMock('../../modules/billing/ui/client', async (orig) => ({ ...(await orig<object>()), invoiceDocument: async () => o.doc ?? docWith('open', 0), ...(o.voidImpl ? { voidInvoice: o.voidImpl } : {}), ...(o.retImpl ? { returnToDraft: o.retImpl } : {}) }));
  HTMLDialogElement.prototype.showModal ||= function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close ||= function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  const { InvoiceLifecycle } = await import('../../modules/billing/ui/invoice/InvoiceLifecycle');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => { root.render(<InvoiceLifecycle me={{ user: { role: o.role ?? 'owner' }, permissions: o.permissions ?? ['billing.recordPayment'] } as never} id={base.id} onClose={() => {}} onChanged={o.onChanged} onEditDraft={o.onEditDraft} />); });
  await act(async () => { await new Promise(r => setTimeout(r, 20)); });
}
const retBtn = () => [...host.querySelectorAll('button')].find(b => b.textContent === 'إرجاع لمسودة') as HTMLButtonElement | undefined;
const type = async (el: HTMLInputElement, v: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }); };
it('return-to-draft matches the server permission: owner and admin see it, sales and the permissionless do not', { timeout: 20000 }, async () => {
  await open({ role: 'owner' }); expect(retBtn()).toBeDefined();
  await act(async () => { root.unmount(); }); host.remove(); vi.resetModules();
  await open({ role: 'admin' }); expect(retBtn()).toBeDefined();
  await act(async () => { root.unmount(); }); host.remove(); vi.resetModules();
  await open({ role: 'sales' }); expect(retBtn()).toBeUndefined();
  await act(async () => { root.unmount(); }); host.remove(); vi.resetModules();
  await open({ role: 'admin', permissions: [] }); expect(retBtn()).toBeUndefined();
});
it('unpaid issued invoice: return-to-draft asks for an Arabic reason and opens the replacement draft', { timeout: 20000 }, async () => {
  const calls: string[] = [], edits: string[] = [];
  await open({ retImpl: async (_me, _id, reason) => { calls.push(reason); return { invoice_id: base.id, draft_id: '01JDRAFTABCDEFGHJKMNPQRSTV', replay: false }; }, onEditDraft: (fam, draft) => edits.push(fam + '|' + draft) });
  await act(async () => retBtn()!.click());
  const input = host.querySelector('.open-invoice-void input') as HTMLInputElement;
  const confirm = [...host.querySelectorAll('button')].find(b => b.textContent === 'تأكيد الإرجاع لمسودة') as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  await type(input, 'غلط في بند الاشتراك');
  await act(async () => confirm.click());
  expect(calls).toEqual(['غلط في بند الاشتراك']);
  expect(edits).toEqual([FAM + '|01JDRAFTABCDEFGHJKMNPQRSTV']);
});
it('paid, void or credit-settled invoice: no return-to-draft button', { timeout: 20000 }, async () => {
  await open({ doc: docWith('paid', 500) }); expect(retBtn()).toBeUndefined();
  await act(async () => { root.unmount(); }); host.remove(); vi.resetModules();
  await open({ doc: docWith('void', 0) }); expect(retBtn()).toBeUndefined();
  await act(async () => { root.unmount(); }); host.remove(); vi.resetModules();
  await open({ doc: docWith('open', 0, { credit_applied: 100 }) }); expect(retBtn()).toBeUndefined();
});

it('بند 7: مسار الإلغاء المباشر القديم مش موجود في الواجهة — مفيش زرار إلغاء ولا وعد بعكس الدفعات تلقائيًا', { timeout: 20000 }, async () => {
  await open({ doc: docWith('open', 0) });
  expect([...host.querySelectorAll('button')].some(b => (b.textContent ?? '').includes('إلغاء الفاتورة'))).toBe(false);
  expect(host.textContent).not.toContain('هتتعكس الدفعات الأول');
  expect(host.textContent).not.toContain('سبب الإلغاء');
});
it('فاتورة عليها دفعات: الإرجاع متاح بس النص بيوجّه لعكس الدفعة من المدينون المتأخرون', { timeout: 20000 }, async () => {
  await open({ doc: docWith('partial', 1000) });
  expect(retBtn()).toBeUndefined();
  expect(host.textContent).toContain('اعكس الدفعة الأول من «المدينون المتأخرون» ← «عكس دفعة»');
});
