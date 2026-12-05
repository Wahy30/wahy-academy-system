// R1 (QA 5 ديسمبر): الإصدار من صفحة المسودة لازم يوصل لصفحة الفاتورة الجديدة عبر App — الاختبار على مستوى Billing نفسه
// (الكاشف الحقيقي كان إن الـwrapper بينسى يمرّر onOpenInvoice لـScreen).
/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { Billing } from '../../modules/billing/ui/Billing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };
const DRAFT = '01M91TNGKR9H10HM3FRMZQ9B3X', NEW_ID = '01M91TP343ZA2CVN4QXTY2Q4GR', FAM = '01M8S3DZSZAR5SQ47A94BTH8MR';
const me = { user: { id: 'u_owner', name: 'المالك', username: 'o', role: 'owner', totp_enabled: true, mfa_required: true }, permissions: ['billing.read', 'billing.recordPayment', 'billing.voidInvoice', 'billing.notes', 'billing.readLedger'] } as never;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; vi.unstubAllGlobals(); });

it('من صفحة المسودة: الإصدار بينادي onOpenInvoice بمعرّف الفاتورة الجديدة', { timeout: 20000 }, async () => {
  const opened: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
    if (init?.method === 'POST' && u.includes('/invoice-drafts/') && u.endsWith('/confirm')) return json({ invoice_id: NEW_ID });
    if (u.includes('/billing/invoices/' + DRAFT + '/page')) return json({ draft: { id: DRAFT, family_id: FAM, reference: null, period_start: '2026-11-01', period_end: '2026-12-01', due_date: '2026-11-05', currency: 'USD', subtotal: 1000, discount_total: 0, total: 1000, status: 'draft', family_name: 'أسرة محمد', lines: [], returned: false }, actions: { confirm_draft: { visible: true, allowed: true }, cancel_draft: { visible: true, allowed: true }, note: { visible: false } }, balances: null, payments: null, credit_notes: null, chatter: [], notes: [] });
    return json({ rows: [], events: [], next_cursor: null, total: 0, families: [], sources: [] });
  }));
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<Billing me={me} initialInvoiceId={DRAFT} onOpenInvoice={(id) => opened.push(id)} />));
  await act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });
  const btn = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'إصدار الفاتورة');
  expect(btn, host.textContent?.slice(0, 200)).toBeDefined();
  await act(async () => { btn!.click(); for (let i = 0; i < 8; i += 1) await Promise.resolve(); });
  expect(opened).toEqual([NEW_ID]);
});
