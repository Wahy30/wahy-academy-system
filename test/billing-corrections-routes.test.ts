// Ahmed 29 Nov 2026: overdue, reversal and refund screens. Route adapters only; the services keep their own tests.
// Fictional data and local D1 only.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { active, env, invoice, refundGate, run, ulid } from './support/accounting-review-2';
import { createCard, req, resetFamilies } from './support/families-harness';

beforeAll(async () => { await resetFamilies(); await active('invoice', 'payment'); });
beforeEach(async () => { await run("DELETE FROM settings WHERE key='finance.refunds_enabled'"); });

describe('finance correction routes', () => {
  it.each(['sales', 'marketing', 'coordinator', 'teacher'] as const)('%s cannot open any correction route', async (role) => {
    for (const [m, p] of [['GET', '/billing/overdue?currency=USD'], ['POST', '/billing/overdue/emit'], ['GET', '/billing/payments/01HZZZZZZZZZZZZZZZZZZZZZZZ/allocations'], ['POST', '/billing/payment-reversals'], ['GET', '/billing/refund-setup'], ['POST', '/billing/refund-approvals'], ['POST', '/billing/refunds']] as const)
      expect((await req(m, p, role, m === 'POST' ? {} : undefined)).status, `${role} ${m} ${p}`).toBe(403);
  });
  it('م214: the overdue summary counts and sums the whole set, not just the one page of rows, and says it is truncated', async () => {
    const { family } = await createCard('+12025550149');
    const at = '2026-01-01T00:00:00.000Z';
    const before = await req('GET', '/billing/overdue?currency=EGP', 'admin');
    expect(before.json.summary).toEqual({ count: 0, balance: 0, truncated: false });
    const stmts = [];
    for (let i = 0; i < 205; i++) stmts.push(env.DB.prepare("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) VALUES(?1,?2,'2025-01-01','2025-02-01','2025-01-10','EGP',500,0,500,'open',?3,?3)").bind(ulid(), family.id, at));
    await env.DB.batch(stmts);
    const list = await req('GET', '/billing/overdue?currency=EGP', 'admin');
    expect(list.status).toBe(200);
    expect(list.json.invoices).toHaveLength(200);
    expect(list.json.summary).toEqual({ count: 205, balance: 205 * 500, truncated: true });
    // the other currency is not mixed in
    expect((await req('GET', '/billing/overdue?currency=USD', 'admin')).json.summary.truncated).toBe(false);
    await run("DELETE FROM invoices WHERE currency='EGP' AND family_id=?1", family.id);
  });
  it('lists an overdue invoice with its balance, then marks it once', async () => {
    const { id, f } = await invoice((await createCard('+12025550141')).family.id);
    const ref = (await env.DB.prepare('SELECT reference FROM invoices WHERE id=?1').bind(id).first<{ reference: string }>())!.reference;
    const list = await req('GET', '/billing/overdue?currency=USD', 'admin');
    expect(list.status).toBe(200);
    expect(list.json.invoices.filter((i: { id: string }) => i.id === id)).toEqual([expect.objectContaining({ id, family_id: f, total: 1000, allocated: 0, balance: 1000, marked: false, currency: 'USD', reference: ref })]);
    expect(list.json.grace_days).toBe(7);
    const emit = await req('POST', '/billing/overdue/emit', 'admin', { currency: 'USD' });
    expect(emit.status).toBe(200); expect(emit.json.event_ids.length).toBeGreaterThanOrEqual(1);
    expect((await req('GET', '/billing/overdue?currency=USD', 'admin')).json.invoices.find((i: { id: string }) => i.id === id).marked).toBe(true);
    expect((await req('POST', '/billing/overdue/emit', 'admin', { currency: 'USD' })).json.event_ids).toHaveLength(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE name='invoice.overdue' AND json_extract(payload_json,'$.invoiceId')=?1").bind(id).first('n')).toBe(1);
  });
  it('rejects a bad currency or extra fields', async () => {
    expect((await req('GET', '/billing/overdue?currency=EUR', 'admin')).status).toBe(400);
    expect((await req('GET', '/billing/overdue', 'admin')).status).toBe(400);
    expect((await req('POST', '/billing/overdue/emit', 'admin', { currency: 'USD', extra: 1 })).status).toBe(400);
  });
  it('payment allocations: unknown payment is 404', async () => {
    expect((await req('GET', '/billing/payments/01HZZZZZZZZZZZZZZZZZZZZZZZ/allocations', 'owner')).status).toBe(404);
  });
  it('payment allocations carry the resulting invoice status and balance (ChatGPT M206-M02)', async () => {
    const { id, f } = await invoice((await createCard('+12025550142')).family.id);
    const pay = ulid(), alloc = ulid(), at = '2026-03-10T12:00:00.000Z';
    await run("INSERT INTO payments(id,family_id,kind,amount,currency,paid_at,idempotency_key_hash,request_hash,txn_ref_hash,created_at,created_by,updated_at) VALUES(?1,?2,'payment',300,'USD',?3,?4,?5,NULL,?3,'user:u_admin',?3)", pay, f, at, 'a'.repeat(63) + '1', 'b'.repeat(63) + '2');
    await run("INSERT INTO payment_allocations(id,payment_id,invoice_id,currency,amount,invoice_status_after,created_at,updated_at) VALUES(?1,?2,?3,'USD',300,'partial',?4,?4)", alloc, pay, id, at);
    await run("UPDATE invoices SET status='partial' WHERE id=?1", id);
    const ref = (await env.DB.prepare('SELECT reference FROM invoices WHERE id=?1').bind(id).first<{ reference: string }>())!.reference;
    const r = await req('GET', '/billing/payments/' + pay + '/allocations', 'admin');
    expect(r.status).toBe(200);
    expect(r.json.allocations).toEqual([expect.objectContaining({ id: alloc, invoice_id: id, amount: 300, invoice_status: 'partial', invoice_balance: 700, invoice_reference: ref })]);
  });
  it('بند 9: خانة عكس الدفعة تقبل رقم الدفعة المقروء PAY/YYYY/NNNNN وترجع نفس بيانات المعرّف الداخلي', async () => {
    const { id, f } = await invoice((await createCard('+12025550143')).family.id);
    const pay = ulid(), alloc = ulid(), at = '2026-03-11T12:00:00.000Z', ref = 'PAY/2026/00999';
    await run("INSERT INTO payments(id,family_id,kind,amount,currency,paid_at,idempotency_key_hash,request_hash,txn_ref_hash,reference,created_at,created_by,updated_at) VALUES(?1,?2,'payment',300,'USD',?3,?4,?5,NULL,?6,?3,'user:u_admin',?3)", pay, f, at, 'c'.repeat(63) + '1', 'd'.repeat(63) + '2', ref);
    await run("INSERT INTO payment_allocations(id,payment_id,invoice_id,currency,amount,invoice_status_after,created_at,updated_at) VALUES(?1,?2,?3,'USD',300,'partial',?4,?4)", alloc, pay, id, at);
    await run("UPDATE invoices SET status='partial' WHERE id=?1", id);
    const byRef = await req('GET', '/billing/payment-allocations?reference=' + encodeURIComponent(ref), 'admin');
    const byId = await req('GET', '/billing/payments/' + pay + '/allocations', 'admin');
    expect(byRef.status).toBe(200);
    expect(byRef.json).toEqual(byId.json);
    expect(byRef.json.payment).toMatchObject({ id: pay, family_id: f });
    expect((await req('GET', '/billing/payment-allocations?reference=PAY%2F2026%2F09999', 'admin')).status).toBe(404);
    expect((await req('GET', '/billing/payment-allocations?reference=nope', 'admin')).status).toBe(400);
    expect((await req('GET', '/billing/payment-allocations?reference=' + encodeURIComponent(ref), 'sales')).status).toBe(403);
  });
  it('QA 3 Dec: قراءة إشعار دائن على فاتورة بترجع رقم الفاتورة المخزّن نفسه، مش «غير متاح»', async () => {
    const { id } = await invoice((await createCard('+12025550144')).family.id);
    const ref = (await env.DB.prepare('SELECT reference FROM invoices WHERE id=?1').bind(id).first<{ reference: string }>())!.reference;
    const r = await req('GET', '/billing/invoices/' + id + '/credit', 'admin');
    expect(r.status).toBe(200);
    expect(r.json.invoice).toMatchObject({ id, reference: ref });
    expect(typeof r.json.invoice.reference).toBe('string');
    expect(r.json.invoice.reference).not.toBe('غير متاح');
  });
  it('المسار المباشر لإلغاء فاتورة صادرة ممنوع على السيرفر نفسه، مش مخفي في الواجهة بس', async () => {
    const { id } = await invoice((await createCard('+12025550145')).family.id);
    const r = await req('POST', '/billing/invoices/' + id + '/void', 'owner', { reason_code: 'correction' });
    expect(r.status).toBe(409);
    // قرار أحمد 4 Dec 2026: الجسم بيحمل السبب بالاسم ونص السبب العربي الموحد، مش نص إنجليزي/تقني.
    expect(r.json.error.reason).toBe('invalid_state');
  });
  it('refund setup lists the other owner/admin and whether refunds are switched on', async () => {
    const off = await req('GET', '/billing/refund-setup', 'admin');
    expect(off.status).toBe(200);
    expect(off.json.enabled).toBe(false);
    expect(off.json.requesters.map((u: { id: string }) => u.id)).toContain('u_owner');
    expect(off.json.requesters.map((u: { id: string }) => u.id)).not.toContain('u_admin');
    await refundGate();
    expect((await req('GET', '/billing/refund-setup', 'admin')).json.enabled).toBe(true);
  });
  it('a refund approval for oneself is refused', async () => {
    await refundGate();
    const r = await req('POST', '/billing/refund-approvals', 'admin', { payment_id: '01HZZZZZZZZZZZZZZZZZZZZZZZ', amount: 100, currency: 'USD', reason_code: 'other', allocations: [{ allocation_id: '01HZZZZZZZZZZZZZZZZZZZZZZY', amount: 100 }], idempotency_key: crypto.randomUUID(), requester_user_id: 'u_admin' });
    expect(r.status).toBe(403);
  });
});

// QA 5 ديسمبر: الرسالة المفصّلة اللي المسار بيبعتها (اسم المصدر/اسم الموظف) كانت بتتبدل بنص القاموس العام
// في errorBody، فالموظف كان بيشوف رسالة من غير الاسم. الرد لازم يطلع بالنص المفصّل العربي.
describe('detailed Arabic business messages survive the API error body', () => {
  it('a switched-off ledger source answers with an Arabic message naming the source', async () => {
    const accts = (await env.DB.prepare('SELECT id FROM ledger_accounts WHERE active=1 AND is_cash_type=1 LIMIT 2').all<{ id: string }>()).results;
    expect(accts.length).toBe(2);
    await run("UPDATE financial_source_types SET active=0 WHERE code='account_transfer'");
    const res = await req('POST', '/billing/ledger/transfers', 'owner', { transfer_id: ulid(), from_account_id: accts[0]!.id, to_account_id: accts[1]!.id, currency: 'EGP', amount: 100, posting_date: '2026-12-05' });
    expect(res.status).toBe(409);
    expect(res.json.error.reason).toBe('ledger_source_switched_off');
    expect(res.json.error.message).toContain('تحويل بين حسابين');
    expect(res.json.error.message).toContain('إعدادات الحسابات');
    expect(res.json.error.message).toContain('مصادر دفتر الحسابات');
  }, 60000);
});
