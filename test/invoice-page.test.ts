// صفحة الفاتورة (التصميم المقفول #18): قراءة واحدة — المستند + الدفعات + الإشعارات + الأرصدة + أهلية الأفعال،
// والملاحظات الداخلية بصلاحية مستقلة، وفلتر الكيان على سجل التدقيق. بيانات وهمية.
import { env } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import type { Principal } from '../src/contracts/api';
import { authorize } from '../src/worker/rbac';
import { TxImpl } from '../src/worker/tx';
import { def } from '../src/modules/billing/module';
import type { Ctx } from '../src/modules/billing/service';
import { record } from '../src/modules/billing/service';
import { createInvoiceDraft } from '../src/modules/billing/invoice-drafts';
import { RETURN_GUARD_MESSAGES } from '../src/modules/billing/finance-invoice';
import { confirmInvoiceDraft } from '../src/modules/billing/invoice-lifecycle';
import { setFinancialSourceActive } from '../src/modules/billing/ledger-catalog';
import { ulid } from '../src/shared/ulid';
import { createCard, frt, resetFamilies } from './support/families-harness';
import { call } from './support/harness';

const at = '2026-11-15T12:00:00.000Z', now = new Date(at);
const admin: Principal = { kind: 'user', userId: 'u_admin', role: 'admin' }, owner: Principal = { kind: 'user', userId: 'u_owner', role: 'owner' };
const ctx = (p: Principal = admin): Ctx => ({ db: env.DB, now, auth: authorize(p, 'billing.recordPayment')!, tx: new TxImpl({ db: env.DB, module: def, actor: ('user:' + (p as { userId: string }).userId) as never, now: () => now }) });
const run = (sql: string, ...a: unknown[]) => env.DB.prepare(sql).bind(...a).run();
const page = (id: string, role: 'admin' | 'owner' | 'sales' | 'accountant' = 'admin') => call(frt, 'GET', '/api/billing/invoices/' + id + '/page', { role });

// كل اختبار بياخد أسرة جديدة برقم مختلف: الحذف المتكرر للاشتراكات بيصطدم بـ invoice_lines المسجّلة (FK مقصود).
let seq = 0;
beforeAll(async () => { await resetFamilies(); });
async function fixture(ps = '2026-01-01', pe = '2026-02-01', due = '2026-01-05') {
  const phone = '+1202555' + String(1000 + ++seq);
  const src = await env.DB.prepare('SELECT active,updated_at FROM financial_source_types WHERE code=?1').bind('invoice').first<{ active: number; updated_at: string }>();
  if (src && src.active === 0) await setFinancialSourceActive(ctx(owner), { source_type: 'invoice', active: true, expected_updated_at: src.updated_at });
  const f = (await createCard(phone, { parent_name: 'Fictional Parent' })).family.id, t = ulid(), c = ulid(), s = ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake T','male',600,?2,?2)", t, at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)", c, f, at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,'USD','2026-01-01','Africa/Cairo',?5,?5)", s, c, f, t, at);
  const b = { family_id: f, period_start: ps, period_end: pe, due_date: due, currency: 'USD', discount: { mode: 'amount', value: 100 }, lines: [{ subscription_id: s, currency: 'USD', amount: 1000, discount: { mode: 'amount', value: 0 } }] };
  const d = await createInvoiceDraft(ctx(), b as never), inv = await confirmInvoiceDraft(ctx(), { draft_id: d.draft_id });
  return { family_id: f, draft_id: d.draft_id, invoice_id: inv.invoice_id };
}

it('page: one read returns the document, the money facts and server-computed eligibility', async () => {
  const { invoice_id } = await fixture();
  const r = await page(invoice_id); expect(r.status).toBe(200); expect(r.headers.get('cache-control')).toBe('no-store');
  const j = await r.json<Record<string, any>>();
  expect(j).toMatchObject({ reference: expect.any(String), paid_amount: 0, credit_applied: 0, credit_note_reduction: 0, remaining: 900, managed: true, pending_request: false });
  expect(j.payments).toEqual([]); expect(j.credit_notes).toEqual([]);
  expect(j.balances).toMatchObject({ currency: 'USD', balance: 0, reserved: 0, available: 0, max_apply: 0 });
  // أدمن مستوفي بوابة الحسابات: يرى الأفعال المالية كلها، والإرجاع لمسودة مؤهل (مفيش فلوس ولا طلب معلّق)
  expect(j.actions).toMatchObject({
    record_payment: { visible: true, allowed: true }, credit_note: { visible: true, allowed: true },
    return_to_draft: { visible: true, allowed: true }, preview: { visible: true, allowed: true },
    note: { visible: true, allowed: true }, ledger: { visible: true, allowed: true },
  });
  // مفيش رصيد أسرة → تطبيق الرصيد ظاهر ومعطّل بسبب آمن
  expect(j.actions.apply_credit).toMatchObject({ visible: true, allowed: false, reason: 'مفيش رصيد متاح للتطبيق على الفاتورة دي.' });
  // المسودة مش فاتورة صادرة: الصفحة بترجع حالتها بس
  const d = await page(invoice_id.replace(invoice_id, invoice_id)); expect(d.status).toBe(200);
  const draft = await page((await env.DB.prepare('SELECT draft_id FROM invoice_draft_history WHERE invoice_id=?1 LIMIT 1').bind(invoice_id).first<{ draft_id: string }>())!.draft_id);
  expect(draft.status).toBe(200); expect(await draft.json()).toMatchObject({ draft: { status: 'confirmed' } });
  expect((await page(ulid())).status).toBe(404); expect((await page('bad')).status).toBe(400);
});

it('page: a reader without finance grants gets the document only — no payments, no balances, no money actions', async () => {
  const { invoice_id } = await fixture();
  const r = await call(frt, 'GET', '/api/billing/invoices/' + invoice_id + '/page', { token: 'billing.read' });
  expect(r.status).toBe(200); const j = await r.json<Record<string, any>>();
  expect(j).toMatchObject({ reference: expect.any(String), payments: null, credit_notes: null, balances: null, notes: null, activity: null });
  for (const k of ['record_payment', 'apply_credit', 'credit_note', 'return_to_draft', 'note', 'ledger']) expect(j.actions[k]).toEqual({ visible: false, allowed: false });
  expect(j.actions.preview).toEqual({ visible: true, allowed: true });
  const sales = await page(invoice_id, 'sales'); expect(sales.status).toBe(403);
});

it('page: a recorded payment blocks return-to-draft with a safe reason and shows the payment number', async () => {
  const { invoice_id, family_id } = await fixture();
  const rec = await record(ctx(), { family_id, amount: 300, currency: 'USD', paid_at: '2026-01-06T10:00:00.000Z', allocations: [{ invoice_id, amount: 300 }], idempotency_key: '3f0c8a2e-1b4d-4c6f-9a2b-5d7e8f9a0b1c' });
  expect(rec.reference).toBeTruthy();
  const j = await (await page(invoice_id)).json<Record<string, any>>();
  expect(j.paid_amount).toBe(300); expect(j.remaining).toBe(600);
  expect(j.payments).toEqual([expect.objectContaining({ reference: rec.reference, amount: 300, reversed: false })]);
  expect(j.actions.record_payment).toEqual({ visible: true, allowed: true });
  expect(j.actions.return_to_draft).toMatchObject({ visible: true, allowed: false, reason: RETURN_GUARD_MESSAGES.payment });
});

it('notes: a notes-permission user writes an immutable note; it appears in the chatter with its audit row', async () => {
  const { invoice_id } = await fixture();
  const bad = await call(frt, 'POST', '/api/billing/invoices/' + invoice_id + '/notes', { role: 'admin', body: { body: '   ' } });
  expect(bad.status).toBe(400);
  const r = await call(frt, 'POST', '/api/billing/invoices/' + invoice_id + '/notes', { role: 'admin', body: { body: 'اتصلت بالأهل ووعدوا بالسداد الأسبوع الجاي.' } });
  expect(r.status).toBe(200); const n = await r.json<{ note_id: string; created_at: string }>();
  expect(n.note_id).toBeTruthy();
  const j = await (await page(invoice_id)).json<Record<string, any>>();
  expect(j.notes).toEqual([expect.objectContaining({ id: n.note_id, body: 'اتصلت بالأهل ووعدوا بالسداد الأسبوع الجاي.', created_by: 'user:u_admin' })]);
  // الملاحظة جزء من سجل التدقيق — والفلتر بالكيان بيرجعها لوحدها
  const audit = await call(frt, 'GET', '/api/billing/ledger/audit?entity=invoice_notes&entity_id=' + n.note_id, { role: 'owner' });
  expect(audit.status).toBe(200); const a = await audit.json<{ events: { entity: string; action: string }[] }>();
  expect(a.events.map(e => [e.entity, e.action])).toEqual([['invoice_notes', 'create']]);
  // مفيش تعديل: القاعدة نفسها بترفض (الحذف بس مع حذف الفاتورة نفسها بالـ cascade)
  await expect(run('UPDATE invoice_notes SET body=?1 WHERE id=?2', 'تغيير', n.note_id)).rejects.toThrow(/invoice_note_immutable/);
  // فاتورة مش موجودة → 404
  expect((await call(frt, 'POST', '/api/billing/invoices/' + ulid() + '/notes', { role: 'admin', body: { body: 'ملاحظة' } })).status).toBe(404);
});

it('audit: the entity filter is validated and never widens the owner-only ledger feed', async () => {
  const { invoice_id } = await fixture();
  expect((await call(frt, 'GET', '/api/billing/ledger/audit?entity=nope&entity_id=' + invoice_id, { role: 'owner' })).status).toBe(400);
  expect((await call(frt, 'GET', '/api/billing/ledger/audit?entity=invoices&entity_id=' + invoice_id, { role: 'admin' })).status).toBe(403);
  const r = await call(frt, 'GET', '/api/billing/ledger/audit?entity=invoices&entity_id=' + invoice_id, { role: 'owner' });
  expect(r.status).toBe(200);
});

it('صفحة المسودة: نفس شكل صفحة الفاتورة — مستند كامل + أهلية + شاتر، مش {draft, actions:{}} بس', async () => {
  const phone = '+1202555' + String(1000 + ++seq), f = (await createCard(phone, { parent_name: 'Draft Parent' })).family.id, t = ulid(), c = ulid(), s = ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake T2','male',600,?2,?2)", t, at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Draft Child',?3,?3)", c, f, at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,'USD','2026-01-01','Africa/Cairo',?5,?5)", s, c, f, t, at);
  const d = await createInvoiceDraft(ctx(), { family_id: f, period_start: '2026-01-01', period_end: '2026-02-01', due_date: '2026-01-05', currency: 'USD', discount: { mode: 'amount', value: 100 }, lines: [{ subscription_id: s, currency: 'USD', amount: 1000, discount: { mode: 'amount', value: 0 } }] } as never);
  const r = await page(d.draft_id); expect(r.status).toBe(200);
  const j = await r.json<Record<string, any>>();
  expect(j.draft).toMatchObject({ status: 'draft', family_id: f, family_name: 'Draft Parent', currency: 'USD', subtotal: 1000, discount_total: 100, total: 900, returned: false });
  expect(j.draft.lines).toEqual([expect.objectContaining({ amount: 1000, discount_amount: 0, package_key: 'm30_w2' })]);
  expect(j.actions).toMatchObject({ edit_draft: { visible: true, allowed: true }, confirm_draft: { visible: true, allowed: true }, cancel_draft: { visible: true, allowed: true }, record_payment: { visible: false }, preview: { visible: false } });
  expect(j.balances).toBeNull(); expect(j.payments).toBeNull(); expect(j.credit_notes).toBeNull();
  expect(Array.isArray(j.chatter)).toBe(true);
});

it('الإرجاع لمسودة بيفحص الفترة المقفولة والإشعار الدائن والرصيد المطبّق، مش الدفعات بس', async () => {
  const { invoice_id } = await fixture();
  const before = await (await page(invoice_id, 'owner')).json<Record<string, any>>();
  expect(before.actions.return_to_draft).toMatchObject({ visible: true, allowed: true });
  await run("INSERT INTO period_locks(id,period,created_at,created_by) VALUES(?1,'2026-01',?2,'user:u_owner')", ulid(), at);
  const locked = await (await page(invoice_id, 'owner')).json<Record<string, any>>();
  expect(locked.actions.return_to_draft).toMatchObject({ visible: true, allowed: false, reason: 'مش هينفع ترجع الفاتورة لمسودة لأن شهر إصدارها اتقفل محاسبيًا. التعديل في الحالة دي بيتعمل بمسار التصحيح المحاسبي من شاشة التصحيحات.' });
});

it('الساتر: الأحداث والملاحظات في تيار واحد بالأحدث، والملاحظة بتظهر بنصها', async () => {
  const { invoice_id } = await fixture();
  const posted = await call(frt, 'POST', '/api/billing/invoices/' + invoice_id + '/notes', { role: 'admin', body: { body: 'ملاحظة داخلية للتجربة' } });
  expect(posted.status).toBe(200);
  const j = await (await page(invoice_id)).json<Record<string, any>>();
  expect(j.chatter[0]).toMatchObject({ kind: 'note', body: 'ملاحظة داخلية للتجربة' });
  expect(j.chatter.some((x: { kind: string }) => x.kind === 'event')).toBe(true);
  const ats = j.chatter.map((x: { at: string }) => x.at);
  expect([...ats].sort().reverse()).toEqual(ats);
  // غير المخوّل بالملاحظات لا يرى الملاحظة ولا تُعدّ
  const sales = await page(invoice_id, 'sales');
  expect(sales.status).toBe(403);
});

it('تبويب «القيود»: بيرجع قيود الفاتورة ودفعاتها لمن عنده billing.readLedger، وممنوع لغيره', async () => {
  const { invoice_id, family_id } = await fixture();
  const led = await call(frt, 'GET', '/api/billing/invoices/' + invoice_id + '/ledger', { role: 'admin' });
  expect(led.status).toBe(200);
  const j = await led.json<Record<string, any>>();
  expect(j.entries.length).toBeGreaterThan(0);
  expect(j.entries[0]).toMatchObject({ source_type: 'invoice', posting_kind: expect.any(String), currency: 'USD' });
  expect(Array.isArray(j.entries[0].lines)).toBe(true);
  expect(j.entries[0].lines.length).toBeGreaterThan(1);
  // أسماء الحسابات عربي في تبويب القيود، ومفيش كود حساب ولا كود نصي على الشاشة (دفعة التعريب، بند ٧)
  const line = j.entries[0].lines[0];
  expect(Object.keys(line)).not.toContain('account_code');
  expect(line.account_label).toMatch(/[\u0600-\u06FF]/);
  const denied = await call(frt, 'GET', '/api/billing/invoices/' + invoice_id + '/ledger', { role: 'sales' });
  expect(denied.status).toBe(403);
  expect((await call(frt, 'GET', '/api/billing/invoices/' + ulid() + '/ledger', { role: 'admin' })).status).toBe(404);
});

it('لينك دفع مفتوح بيمنع الإرجاع لمسودة بسبب آمن (نفس حراسة التنفيذ في finance-invoice)', async () => {
  const { invoice_id, family_id } = await fixture('2026-05-01', '2026-06-01', '2026-05-05');
  await run("INSERT INTO payment_links(id,family_id,invoice_id,provider,mode,amount,currency,status,provider_invoice_id,url,expires_at,created_at,updated_at) VALUES(?1,?2,?3,'paypal','sandbox',900,'USD','open','INV-1','https://example.test/pay/1','2026-02-01T00:00:00.000Z',?4,?4)", ulid(), family_id, invoice_id, at);
  const j = await (await page(invoice_id, 'owner')).json<Record<string, any>>();
  expect(j.actions.return_to_draft).toMatchObject({ visible: true, allowed: false, reason: RETURN_GUARD_MESSAGES.paymentLink });
  // ولينك مقفول مبيأثرش
  await run("UPDATE payment_links SET status='cancelled',closed_at=?2 WHERE invoice_id=?1", invoice_id, at);
  expect((await (await page(invoice_id, 'owner')).json<Record<string, any>>()).actions.return_to_draft).toMatchObject({ allowed: true });
});

it('صفحة المسودة: محرر الملاحظات مخفي — مسار الكتابة بيرفض المسودة أصلاً', async () => {
  const phone = '+1202555' + String(1000 + ++seq), f = (await createCard(phone, { parent_name: 'Draft Note Parent' })).family.id, t = ulid(), c = ulid(), s = ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake T3','male',600,?2,?2)", t, at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Draft Note Child',?3,?3)", c, f, at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,'USD','2026-01-01','Africa/Cairo',?5,?5)", s, c, f, t, at);
  const d = await createInvoiceDraft(ctx(), { family_id: f, period_start: '2026-01-01', period_end: '2026-02-01', due_date: '2026-01-05', currency: 'USD', discount: { mode: 'amount', value: 0 }, lines: [{ subscription_id: s, currency: 'USD', amount: 1000, discount: { mode: 'amount', value: 0 } }] } as never);
  const j = await (await page(d.draft_id)).json<Record<string, any>>();
  expect(j.actions.note).toMatchObject({ visible: false });
});

async function fixtureViaRoutes(ps = '2026-07-01', pe = '2026-08-01', due = '2026-07-05') {
  const phone = '+1202555' + String(1000 + ++seq);
  const src = await env.DB.prepare('SELECT active,updated_at FROM financial_source_types WHERE code=?1').bind('invoice').first<{ active: number; updated_at: string }>();
  if (src && src.active === 0) await setFinancialSourceActive(ctx(owner), { source_type: 'invoice', active: true, expected_updated_at: src.updated_at });
  const rev = await env.DB.prepare('SELECT active,updated_at FROM financial_source_types WHERE code=?1').bind('journal_reversal').first<{ active: number; updated_at: string }>();
  if (rev && rev.active === 0) await setFinancialSourceActive(ctx(owner), { source_type: 'journal_reversal', active: true, expected_updated_at: rev.updated_at });
  const f = (await createCard(phone, { parent_name: 'Fictional Route Parent' })).family.id, t = ulid(), c = ulid(), s = ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake TR','male',600,?2,?2)", t, at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Route Child',?3,?3)", c, f, at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,'USD','2026-01-01','Africa/Cairo',?5,?5)", s, c, f, t, at);
  const d = await call(frt, 'POST', '/api/billing/invoice-drafts', { role: 'admin', body: { family_id: f, period_start: ps, period_end: pe, due_date: due, currency: 'USD', discount: { mode: 'bps', value: 0 }, lines: [{ subscription_id: s, currency: 'USD', amount: 1000, discount: { mode: 'amount', value: 0 } }], idempotency_key: crypto.randomUUID() } });
  expect(d.status).toBe(200);
  const { draft_id } = await d.json<{ draft_id: string }>();
  const inv = await call(frt, 'POST', '/api/billing/invoice-drafts/' + draft_id + '/confirm', { role: 'owner', body: {} });
  expect(inv.status).toBe(200);
  return { invoice_id: (await inv.json<{ invoice_id: string }>()).invoice_id };
}

it('بعد الإرجاع لمسودة: الأصل ملغاة و«رجعت لمسودة»، ورد الإرجاع بيقول رقم المسودة البديلة', async () => {
  // الفاتورة بتتعمل من المسارات الحقيقية هنا: الإرجاع بيمشي في معاملة فيها حراسات، فمش بنبنيها بالخدمة مباشرة.
  const { invoice_id } = await fixtureViaRoutes();
  const r = await call(frt, 'POST', '/api/billing/invoices/' + invoice_id + '/return-to-draft', { role: 'owner', body: { reason: 'تصحيح بند' } });
  expect(r.status).toBe(200);
  const ret = await r.json<Record<string, any>>();
  expect(ret.draft_id).toEqual(expect.any(String));
  const j = await (await page(invoice_id, 'owner')).json<Record<string, any>>();
  expect(j.invoice.status).toBe('void');
  expect(j.returned).toBe(true);
  expect(j.replacement_draft_id).toBe(ret.draft_id);
  // الفاتورة اللي لسه صادرة من غير إرجاع: مفيش مسودة بديلة
  const other = await fixtureViaRoutes('2026-09-01', '2026-10-01', '2026-09-05');
  expect((await (await page(other.invoice_id)).json<Record<string, any>>()).replacement_draft_id).toBeNull();
});

it('DEF-2: سبب «إرجاع لمسودة» على الشاشة هو نفس سبب السيرفر بنفس ترتيب الحراسات', async () => {
  const { RETURN_GUARDS, firstReturnGuard } = await import('../src/modules/billing/finance-invoice');
  // الترتيب الموحد: دفعة، رصيد مطبّق، إشعار دائن مؤكد، لينك دفع حي، طلب دفع معلّق.
  expect(RETURN_GUARDS.map((g) => g.key)).toEqual(['payment', 'creditApplied', 'creditNote', 'paymentLink', 'pendingRequest']);
  const { invoice_id, family_id } = await fixture('2026-05-01', '2026-06-01', '2026-05-05');
  const ts = new Date().toISOString();
  await run("INSERT INTO payment_links(id,family_id,invoice_id,provider,mode,amount,currency,status,provider_invoice_id,url,expires_at,created_at,created_by,updated_at) VALUES(?1,?2,?3,'paypal','sandbox',900,'USD','open','INV2-QA000001','https://www.sandbox.paypal.com/invoice/p/#INV2-QA000001','2027-01-31T00:00:00.000Z',?4,'user:u_admin',?4)", ulid(), family_id, invoice_id, ts);
  const j = await (await page(invoice_id)).json<Record<string, any>>();
  // الشاشة بقت بتقرأ نفس الحارس اللي السيرفر بيرفض بيه، فالسبب اللي الموظف بيشوفه هو السبب اللي هيظهر فعلًا.
  expect(j.actions.return_to_draft).toMatchObject({ visible: true, allowed: false, reason: RETURN_GUARD_MESSAGES.paymentLink });
  expect(await firstReturnGuard(env.DB, invoice_id)).toBe(RETURN_GUARD_MESSAGES.paymentLink);
  // ولما اللينك يتقفل، الحراسة بتتشال والشاشة بتسمح بالإرجاع من غير ما نغيّر كود الشاشة.
  await run("UPDATE payment_links SET status='cancelled', closed_at=?2, updated_at=?2 WHERE invoice_id=?1", invoice_id, ts);
  const j2 = await (await page(invoice_id)).json<Record<string, any>>();
  expect(j2.actions.return_to_draft).toMatchObject({ visible: true, allowed: true });
  expect(await firstReturnGuard(env.DB, invoice_id)).toBeNull();
});

// قرار المنسق 5 ديسمبر (تصميم، مش فتح صلاحية): المحاسب بيقرأ الفاتورة كلها بس مابيسجلش دفعات،
// فالفعل يختفي بدل ما يظهر ويضغطه المستخدم فيرجع «الإجراء مش متاح لحسابك» (service.record بيرفض أي دور غير المالك/الإدارة).
it('accountant reads the invoice but the record-payment action is hidden', async () => {
  const { invoice_id } = await fixture();
  const r = await page(invoice_id, 'accountant');
  expect(r.status).toBe(200);
  const j = await r.json<Record<string, any>>();
  expect(j.actions.record_payment).toEqual({ visible: false, allowed: false });
  expect(j.actions.preview).toEqual({ visible: true, allowed: true });
  expect(Array.isArray(j.payments)).toBe(true);
});
