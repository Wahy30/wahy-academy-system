// صفحة الفاتورة (التصميم المقفول #18): الشارات والأرقام والأهلية كلها من قراءة واحدة، والفعل غير المؤهل معطّل بسبب.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const ID = '01JABCDEFGHJKMNPQRSTVW1234', FAM = '01JFAMABCDEFGHJKMNPQRSTVWX';
let host: HTMLDivElement, root: Root;
afterEach(() => { act(() => root?.unmount()); host?.remove(); vi.unstubAllGlobals(); vi.resetModules(); });

const issued = (over: Record<string, unknown> = {}) => ({
  invoice: { id: ID, family_id: FAM, period_start: '2026-11-01', period_end: '2026-12-01', due_date: '2026-11-05', currency: 'USD', subtotal: 1000, discount_total: 100, total: 900, status: 'partial' },
  reference: 'INV/2026/00161', family_name: 'أسرة محمد', paid_amount: 400, credit_applied: 0, credit_note_reduction: 0, remaining: 500,
  lines: [{ subscription_id: 'S1', amount: 1000, discount_amount: 100, child_name: 'يوسف', package_key: 'm30_w2' }],
  actions: { record_payment: { visible: true, allowed: true }, preview: { visible: true, allowed: true }, return_to_draft: { visible: true, allowed: false, reason: 'الفاتورة عليها دفعة مسجلة.' }, note: { visible: true, allowed: true }, ledger: { visible: true, allowed: true } },
  balances: { currency: 'USD', balance: null, reserved: null, available: null, max_apply: null },
  payments: [{ id: 'P1', reference: 'PAY/2026/00089', paid_at: '2026-11-10T10:00:00.000Z', amount: 400, currency: 'USD', reversed: false }],
  credit_notes: [], chatter: [{ kind: 'note', id: 'N1', at: '2026-11-12T09:00:00.000Z', body: 'ملاحظة داخلية' }], notes: [],
  ...over,
});
async function open(page: unknown) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(page), { status: 200, headers: { 'content-type': 'application/json' } })));
  HTMLDialogElement.prototype.showModal ||= function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close ||= function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  const { InvoicePageScreen } = await import('../../modules/billing/ui/invoice/InvoicePageScreen');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => { root.render(<InvoicePageScreen me={{ user: { role: 'admin' }, permissions: ['billing.read', 'billing.recordPayment'] } as never} id={ID} onClose={() => {}} onRecordPayment={() => {}} />); });
  await act(async () => { await new Promise(r => setTimeout(r, 20)); });
}
const button = (t: string) => [...host.querySelectorAll('button')].find(b => b.textContent === t) as HTMLButtonElement | undefined;

it('فاتورة صادرة: شارة «صادرة» وشارة السداد من نفس القوايم، والأرقام والمتبقي معروضة', { timeout: 20000 }, async () => {
  await open(issued());
  expect(host.textContent).toContain('صادرة');
  expect(host.textContent).toContain('مسددة جزئيًا');
  expect(host.textContent).toContain('INV/2026/00161');
  expect(host.textContent).toContain('المتبقي للتحصيل');
  expect(host.textContent).toContain('5.00 USD');
  expect(host.textContent).toContain('يوسف');
  expect(host.textContent).toContain('الرصيد غير متاح حاليًا.');
  expect(host.textContent).toContain('ملاحظة داخلية');
});

it('الفعل المصرّح به غير المؤهل يظهر معطّل بسبب عربي، وغير المصرّح به مخفي', { timeout: 20000 }, async () => {
  await open(issued());
  const ret = button('إرجاع لمسودة')!;
  expect(ret).toBeDefined(); expect(ret.disabled).toBe(true); expect(ret.title).toBe('الفاتورة عليها دفعة مسجلة.');
  expect(button('تسجيل دفعة')?.disabled).toBe(false);
  expect(button('إلغاء المسودة')).toBeUndefined();
  expect(button('إصدار الفاتورة')).toBeUndefined();
});

it('مسودة: شارة «مسودة»، مفيش سداد ولا أزرار فلوس، وأزرار المسودة ظاهرة', { timeout: 20000 }, async () => {
  await open({ draft: { id: '01M8ZKTKX8X225JVQSEYE2SSG0', family_id: FAM, reference: null, period_start: '2026-11-01', period_end: '2026-12-01', due_date: '2026-11-05', currency: 'USD', subtotal: 1000, discount_total: 0, total: 1000, status: 'draft', family_name: 'أسرة محمد', lines: [], returned: false },
    actions: { edit_draft: { visible: true, allowed: true }, confirm_draft: { visible: true, allowed: true }, cancel_draft: { visible: true, allowed: true }, note: { visible: false } },
    balances: null, payments: null, credit_notes: null, chatter: [], notes: [] });
  expect(host.textContent).toContain('مسودة');
  expect(host.textContent).not.toContain('مسددة');
  expect(button('إصدار الفاتورة')?.disabled).toBe(false);
  expect(button('تسجيل دفعة')).toBeUndefined();
  expect(host.textContent).toContain('دي مسودة ولسه ما اتصدرتش.');
});

// R1 (QA 5 ديسمبر): الإصدار من زرار «إصدار الفاتورة» جوه صفحة المسودة لازم ينقل لصفحة الفاتورة الجديدة.
it('إصدار المسودة من صفحة المسودة ينقل لمعرّف الفاتورة الجديدة مش مسار المسودة', { timeout: 20000 }, async () => {
  const NEW_ID = '01M91SVDN3KPDRCYMNC28K7BH0';
  const issuedIds: string[] = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/confirm') && init?.method === 'POST') return new Response(JSON.stringify({ invoice_id: NEW_ID }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ draft: { id: '01M8ZKTKX8X225JVQSEYE2SSG0', family_id: FAM, reference: null, period_start: '2026-11-01', period_end: '2026-12-01', due_date: '2026-11-05', currency: 'USD', subtotal: 1000, discount_total: 0, total: 1000, status: 'draft', family_name: 'أسرة محمد', lines: [], returned: false }, actions: { confirm_draft: { visible: true, allowed: true }, cancel_draft: { visible: true, allowed: true }, note: { visible: false } }, balances: null, payments: null, credit_notes: null, chatter: [], notes: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  const { InvoicePageScreen } = await import('../../modules/billing/ui/invoice/InvoicePageScreen');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<InvoicePageScreen me={{ user: { id: 'u_owner', name: 'المالك', username: 'o', role: 'owner', totp_enabled: true, mfa_required: true }, permissions: ['billing.read', 'billing.voidInvoice', 'billing.recordPayment', 'billing.notes', 'billing.readLedger'] } as never} id="01M8ZKTKX8X225JVQSEYE2SSG0" onClose={() => {}} onIssued={(id) => issuedIds.push(id)} />));
  await act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
  const confirmBtn = button('إصدار الفاتورة');
  expect(confirmBtn, host.textContent?.slice(0, 200)).toBeDefined();
  await act(async () => { confirmBtn!.click(); for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
  expect(issuedIds).toEqual([NEW_ID]);
});

// QA 5 ديسمبر: تعارض إصدار المسودة من صفحتها لازم يقول السبب الحقيقي، مش «السجل ده موجود قبل كده» ولا تعارض مبهم.
it('إصدار مسودة فترة متداخلة يقول إن فيه فاتورة للأسرة في نفس الفترة', { timeout: 20000 }, async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/confirm') && init?.method === 'POST') return new Response(JSON.stringify({ error: { code: 'conflict', message: 'invoice period already issued' } }), { status: 409, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ draft: { id: '01M8ZKTKX8X225JVQSEYE2SSG0', family_id: FAM, reference: 'INV/2026/00138', period_start: '2026-11-01', period_end: '2026-12-01', due_date: '2026-11-05', currency: 'USD', subtotal: 1000, discount_total: 0, total: 1000, status: 'draft', family_name: 'أسرة محمد', lines: [], returned: false }, actions: { confirm_draft: { visible: true, allowed: true }, cancel_draft: { visible: true, allowed: true }, note: { visible: false } }, balances: null, payments: null, credit_notes: null, chatter: [], notes: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  const { InvoicePageScreen } = await import('../../modules/billing/ui/invoice/InvoicePageScreen');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<InvoicePageScreen me={{ user: { id: 'u_owner', name: 'المالك', username: 'o', role: 'owner', totp_enabled: true, mfa_required: true }, permissions: ['billing.read', 'billing.voidInvoice', 'billing.recordPayment', 'billing.notes', 'billing.readLedger'] } as never} id="01M8ZKTKX8X225JVQSEYE2SSG0" onClose={() => {}} onIssued={() => {}} />));
  await act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
  await act(async () => { button('إصدار الفاتورة')!.click(); for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
  expect(host.textContent).toContain('فيه فاتورة للأسرة في فترة متداخلة');
  expect(host.textContent).not.toContain('السجل ده موجود قبل كده');
});

it('إصدار مسودة اتستبدلت بتصحيح يقول إن المسودة مش قابلة للإصدار', { timeout: 20000 }, async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/confirm') && init?.method === 'POST') return new Response(JSON.stringify({ error: { code: 'conflict', message: 'invoice issuance unavailable' } }), { status: 409, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ draft: { id: '01M8ZFFZMHF3Z712Y4NQZQ07JR', family_id: FAM, reference: 'INV/2026/00166', period_start: '2026-11-01', period_end: '2026-12-01', due_date: '2026-11-05', currency: 'USD', subtotal: 1000, discount_total: 0, total: 1000, status: 'draft', family_name: 'أسرة محمد', lines: [], returned: false }, actions: { confirm_draft: { visible: true, allowed: true }, cancel_draft: { visible: true, allowed: true }, note: { visible: false } }, balances: null, payments: null, credit_notes: null, chatter: [], notes: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  const { InvoicePageScreen } = await import('../../modules/billing/ui/invoice/InvoicePageScreen');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<InvoicePageScreen me={{ user: { id: 'u_owner', name: 'المالك', username: 'o', role: 'owner', totp_enabled: true, mfa_required: true }, permissions: ['billing.read', 'billing.voidInvoice', 'billing.recordPayment', 'billing.notes', 'billing.readLedger'] } as never} id="01M8ZFFZMHF3Z712Y4NQZQ07JR" onClose={() => {}} onIssued={() => {}} />));
  await act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
  await act(async () => { button('إصدار الفاتورة')!.click(); for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
  expect(host.textContent).toContain('المسودة مش قابلة للإصدار');
  expect(host.textContent).not.toContain('النظام مش بيحدد سبب التعارض بدقة');
});

// QA 5 ديسمبر (طلب أحمد): سبب منع الإصدار مكتوب على الصفحة من أول ما تفتح، والزرار معطّل.
it('مسودة فترة عليها فاتورة تانية: السبب مكتوب والزرار معطّل من غير أي إرسال', { timeout: 20000 }, async () => {
  const BLOCK = 'الفترة دي عليها فاتورة تانية للأسرة رقم INV/2026/00144. مينفعش تتصدر مسودة تانية لنفس الفترة؛ راجع الفواتير الصادرة.';
  const calls: string[] = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(String(init?.method ?? 'GET') + ' ' + String(url));
    return new Response(JSON.stringify({ draft: { id: '01M8YDET4ZYXRGXFGPX0QQDXT0', family_id: FAM, reference: 'INV/2026/00138', period_start: '2026-11-01', period_end: '2026-12-01', due_date: '2026-11-05', currency: 'USD', subtotal: 1000, discount_total: 0, total: 1000, status: 'draft', family_name: 'أسرة محمد', lines: [], returned: false }, actions: { confirm_draft: { visible: true, allowed: false, reason: BLOCK }, cancel_draft: { visible: true, allowed: true }, note: { visible: false } }, balances: null, payments: null, credit_notes: null, chatter: [], notes: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  const { InvoicePageScreen } = await import('../../modules/billing/ui/invoice/InvoicePageScreen');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<InvoicePageScreen me={{ user: { id: 'u_owner', name: 'المالك', username: 'o', role: 'owner', totp_enabled: true, mfa_required: true }, permissions: ['billing.read', 'billing.voidInvoice', 'billing.recordPayment', 'billing.notes', 'billing.readLedger'] } as never} id="01M8YDET4ZYXRGXFGPX0QQDXT0" onClose={() => {}} onIssued={() => {}} />));
  await act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
  expect(host.textContent).toContain('فاتورة تانية للأسرة رقم INV/2026/00144');
  const btn = button('إصدار الفاتورة')!;
  expect(btn.disabled).toBe(true);
  await act(async () => { btn.click(); for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
  expect(calls.filter(c => c.includes('/confirm'))).toHaveLength(0);
});

it('المعالجات جوه الصفحة: استخدام رصيد الأسرة وإضافة إشعار دائن والقيود', { timeout: 20000 }, async () => {
  const page = issued({
    actions: { apply_credit: { visible: true, allowed: true }, credit_note: { visible: true, allowed: true }, ledger: { visible: true, allowed: true }, note: { visible: false } },
    balances: { currency: 'USD', balance: 5000, reserved: 0, available: 5000, max_apply: 5000, lots: [{ id: 'L1', reference: 'CN/2026/00007', balance: 5000, reserved: 0, available: 5000 }] },
    credit_notes: [{ id: 'CN1', reference: 'CN/2026/00008', amount: 2000, currency: 'USD', status: 'draft', debt_reduction: 2000, credit_amount: 0 }],
  });
  const calls: { url: string; method?: string; body?: unknown }[] = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (String(url).includes('/credit')) return new Response(JSON.stringify({ creditable: 900, reasons: ['correction'] }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (String(url).includes('/ledger')) return new Response(JSON.stringify({ entries: [{ id: 'J1', posting_date: '2026-11-01', posting_kind: 'issue', source_type: 'invoice', currency: 'USD', amount: 900, lines: [{ account_code: 'la_receivable', account_label: 'ذمم الأسر', debit: 900, credit: 0 }] }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (String(url).includes('/billing/credit-applications')) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (String(url).includes('/billing/credit-notes')) return new Response(JSON.stringify({ note_id: 'CN2' }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify(page), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  HTMLDialogElement.prototype.showModal ||= function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close ||= function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  const { InvoicePageScreen } = await import('../../modules/billing/ui/invoice/InvoicePageScreen');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => { root.render(<InvoicePageScreen me={{ user: { role: 'admin' }, permissions: ['billing.read', 'billing.recordPayment'] } as never} id={ID} onClose={() => {}} />); });
  await act(async () => { await new Promise(r => setTimeout(r, 20)); });

  const applyBtn = [...host.querySelectorAll('button')].find(b => b.textContent === 'استخدم رصيد الأسرة') as HTMLButtonElement;
  await act(async () => applyBtn.click());
  const applyGroup = host.querySelector('[role="group"][aria-label="استخدام رصيد الأسرة"]')!;
  expect(applyGroup).not.toBeNull();
  const amount = applyGroup.querySelectorAll('input')[0] as HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(amount, '12.50'); amount.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { (applyGroup.querySelector('button[type="submit"]') as HTMLButtonElement).click(); await new Promise(r => setTimeout(r, 20)); });
  const creditCall = calls.find(c => c.url.includes('/billing/credit-applications'));
  expect(creditCall?.body).toMatchObject({ origin_id: 'L1', invoice_id: ID, amount: 1250, currency: 'USD' });

  const cnBtn = [...host.querySelectorAll('button')].find(b => b.textContent === 'إضافة إشعار دائن') as HTMLButtonElement;
  await act(async () => { cnBtn.click(); await new Promise(r => setTimeout(r, 20)); });
  const cnGroup = host.querySelector('[role="group"][aria-label="إضافة إشعار دائن"]')!;
  expect(cnGroup).not.toBeNull();
  const cnInput = cnGroup.querySelectorAll('input')[0] as HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(cnInput, '5.00'); cnInput.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { (cnGroup.querySelector('button[type="submit"]') as HTMLButtonElement).click(); await new Promise(r => setTimeout(r, 20)); });
  expect(calls.find(c => c.url.includes('/billing/credit-notes'))?.body).toMatchObject({ invoice_id: ID, amount: 500, currency: 'USD', reason_code: 'correction' });

  const ledgerTab = [...host.querySelectorAll('[role="tab"]')].find(b => b.textContent === 'القيود') as HTMLButtonElement;
  await act(async () => { ledgerTab.click(); await new Promise(r => setTimeout(r, 20)); });
  expect(calls.some(c => c.url.includes('/billing/invoices/' + ID + '/ledger'))).toBe(true);
  expect(host.textContent).toContain('ذمم الأسر');
});

// قرار أحمد 4 Dec 2026: قسم «أرصدة متاحة» — كل رصيد بسطر (المبلغ والتاريخ و«إضافة»)، وبيختفي خالص لو مفيش أرصدة.
const lot = (over: Record<string, unknown> = {}) => ({ id: 'L1', source_type: 'credit_note', reference: 'CN/2026/00012', original_amount: 30000, balance: 30000, reserved: 0, available: 30000, created_at: '2026-11-20T09:00:00.000Z', ...over });
const withLots = (lots: unknown[]) => issued({ balances: { currency: 'USD', balance: 30000, reserved: 0, available: 30000, max_apply: 30000, lots }, actions: { ...issued().actions, apply_credit: { visible: true, allowed: true } } });

it('فاتورة صادرة بأرصدة: القسم ظاهر بالمبلغ والتاريخ وزرار «إضافة»، والزرار يفتح الفورم ويحط المبلغ', { timeout: 20000 }, async () => {
  await open(withLots([lot()]));
  const section = host.querySelector('section.invoice-credit-lots')!;
  expect(section).toBeTruthy();
  expect(section.getAttribute('aria-label')).toBe('أرصدة متاحة');
  expect(section.textContent).toContain('CN/2026/00012');
  expect(section.textContent).toContain('300.00 USD');
  expect(section.querySelector('time')?.textContent).toContain('2026');
  const add = [...section.querySelectorAll('button')].find(b => b.textContent === 'إضافة') as HTMLButtonElement;
  expect(add.disabled).toBe(false);
  await act(async () => { add.click(); });
  const form = host.querySelector('form[aria-label="استخدام رصيد الأسرة"]')!;
  expect(form).toBeTruthy();
  expect((form.querySelector('input') as HTMLInputElement).value).toBe('300.00');
});

it('مسودة بأرصدة: نفس القسم ظاهر', { timeout: 20000 }, async () => {
  await open({ draft: { id: '01M8ZKTKX8X225JVQSEYE2SSG0', family_id: FAM, reference: null, period_start: '2026-11-01', period_end: '2026-12-01', due_date: '2026-11-05', currency: 'USD', subtotal: 1000, discount_total: 0, total: 1000, family_name: 'أسرة محمد', lines: [] },
    actions: { edit_draft: { visible: true, allowed: true }, confirm_draft: { visible: true, allowed: true }, cancel_draft: { visible: true, allowed: true }, apply_credit: { visible: true, allowed: true } },
    balances: { currency: 'USD', balance: 30000, reserved: 0, available: 30000, max_apply: 30000, lots: [lot()] }, payments: null, credit_notes: null, chatter: [], notes: [] });
  expect(host.querySelector('section.invoice-credit-lots')).toBeTruthy();
  expect(host.textContent).toContain('أرصدة متاحة');
});

it('مفيش أرصدة: القسم مش موجود خالص', { timeout: 20000 }, async () => {
  await open(withLots([]));
  expect(host.querySelector('section.invoice-credit-lots')).toBeNull();
  expect(host.textContent).not.toContain('أرصدة متاحة');
  expect(host.textContent).toContain('رصيد الأسرة');
});

// QA 5 Dec 2026: سطر شارة المراجعة كان مكتوب «ات راجعت في …» والصح «اتراجعت في …».
it('سطر المراجعة يقرأ «اتراجعت في» ومش «ات راجعت»', { timeout: 20000 }, async () => {
  await open(issued({ review: { reviewed_at: '2026-12-05T09:00:00.000Z', reviewer_name: 'منى', note: null } }));
  const line = host.querySelector('p.hint[role="status"]')!;
  expect(line.textContent).toContain('اتراجعت في');
  expect(host.textContent).not.toContain('ات راجعت');
});

it('فاتورة مسددة: سبب «الفاتورة مسددة.» يظهر مرة واحدة مش مرتين', { timeout: 20000 }, async () => {
  await open(issued({
    invoice: { ...issued().invoice, status: 'paid' },
    actions: { ...issued().actions, record_payment: { visible: true, allowed: false, reason: 'الفاتورة مسددة.' }, apply_credit: { visible: true, allowed: false, reason: 'الفاتورة مسددة.' } },
    balances: { currency: 'USD', balance: 30000, reserved: 0, available: 30000, max_apply: 30000, lots: [lot()] },
  }));
  const hits = (host.textContent ?? '').match(/الفاتورة مسددة\./g) ?? [];
  expect(hits.length).toBe(1);
});
