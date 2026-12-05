// Ahmed 1 Dec 2026 (QA-I15 option A): credit note routes and a refund from the note's credit, end to end over HTTP.
// Fictional data and local D1 only.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { active, env, invoice, late, refundGate, run } from './support/accounting-review-2';
import { createCard, req, resetFamilies } from './support/families-harness';
import { expectErrorBody } from './support/reason-body';

beforeAll(async () => { await resetFamilies(); await active('invoice', 'payment', 'credit_note', 'refund'); });
beforeEach(async () => { await run("DELETE FROM settings WHERE key='finance.refunds_enabled'"); });
const Z = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
/** الخيار أ (قرار أحمد): مفيش إلغاء مباشر للصادرة — إرجاع لمسودة (بيعكس قيد الإصدار ويحوّل الأصل لـ void). */
const retire = (invoiceId: string) => req('POST', `/billing/invoices/${invoiceId}/return-to-draft`, 'owner', { reason: 'إلغاء الفاتورة في الاختبار' });
const reverse = (paymentId: string, mode: string, currency = 'USD') => req('POST', '/billing/payment-reversals', 'owner', { payment_id: paymentId, currency, mode, reason_code: 'correction', reversal_reason: 'إلغاء الفاتورة في الاختبار', idempotency_key: crypto.randomUUID() });

describe('credit note routes', () => {
  it.each(['sales', 'marketing', 'coordinator', 'teacher'] as const)('%s cannot open any credit note route', async (role) => {
    for (const [m, p] of [['GET', `/billing/invoices/${Z}/credit`], ['POST', '/billing/credit-notes'], ['POST', `/billing/credit-notes/${Z}/confirm`], ['POST', `/billing/credit-notes/${Z}/cancel`], ['GET', `/billing/families/${Z}/credit?currency=USD`]] as const)
      expect((await req(m, p, role, m === 'POST' ? {} : undefined)).status, `${role} ${m} ${p}`).toBe(403);
  });
  it('rejects unknown invoice, bad currency and extra body fields', async () => {
    expect((await req('GET', `/billing/invoices/${Z}/credit`, 'owner')).status).toBe(404);
    expect((await req('GET', `/billing/families/${Z}/credit?currency=EUR`, 'owner')).status).toBe(400);
    expect((await req('POST', `/billing/credit-notes/${Z}/confirm`, 'owner', { extra: 1 })).status).toBe(400);
  });
  it('QA-I15: paid confirmed invoice → credit note (two people) → credit lot → linked refund (two people)', async () => {
    const { f, id } = await invoice((await createCard('+12025550151')).family.id);
    const pay = await req('POST', '/billing/payments', 'admin', { family_id: f, amount: 1000, currency: 'USD', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, allocations: [{ invoice_id: id, amount: 1000 }] });
    expect(pay.status).toBe(200);
    // أحمد 1:11 ص: التخصيص بيرجّع رقم الفاتورة المقروء، مش المعرّف الداخلي.
    expect(pay.json.allocations).toEqual([{ invoice_id: id, amount: 1000, status: 'paid', invoice_reference: expect.stringMatching(/^INV\//) }]);
    const paymentId = pay.json.payment_id as string;
    const before = await req('GET', `/billing/invoices/${id}/credit`, 'admin');
    expect(before.status).toBe(200);
    expect(before.json).toMatchObject({ invoice: { id, managed: true, total: 1000, settled: 1000, status: 'paid' }, credited: 0, creditable: 1000, notes: [], reasons: ['correction', 'service_cancelled', 'other'] });
    // A cash refund without the credit lot names the cause.
    await refundGate();
    const allocation = (await env.DB.prepare('SELECT id FROM payment_allocations WHERE payment_id=?1').bind(paymentId).first<{ id: string }>())!.id;
    const facts = { payment_id: paymentId, amount: 300, currency: 'USD', reason_code: 'service_cancelled', allocations: [{ allocation_id: allocation, amount: 300 }], requester_user_id: 'u_admin' };
    const blocked = await req('POST', '/billing/refund-approvals', 'owner', { ...facts, idempotency_key: crypto.randomUUID() });
    expect(blocked.status).toBe(409); expectErrorBody(blocked.json, 'conflict', 'refund blocked: confirmed invoice needs a credit note first', 'refund_needs_credit_note');
    // Credit note: admin drafts, the same admin cannot confirm, the owner confirms.
    const note = await req('POST', '/billing/credit-notes', 'admin', { invoice_id: id, amount: 300, currency: 'USD', reason_code: 'service_cancelled', idempotency_key: crypto.randomUUID() });
    expect(note.status).toBe(200);
    const noteId = note.json.credit_note_id as string;
    expect((await req('POST', `/billing/credit-notes/${noteId}/confirm`, 'admin', {})).status).toBe(403);
    const confirmed = await req('POST', `/billing/credit-notes/${noteId}/confirm`, 'owner', {});
    expect(confirmed.status).toBe(200); expect(confirmed.json).toMatchObject({ credit_note_id: noteId, debt_reduction: 0, credit_amount: 300 });
    // 0140 (ملاحظة دوت 11:43 م): رقم الإشعار لازم يرجع في الاستجابة — الشاشة كانت بتعرض المبلغ والسبب بس.
    expect((await req('GET', `/billing/invoices/${id}/credit`, 'admin')).json).toMatchObject({ credited: 300, creditable: 700, notes: [{ id: noteId, status: 'confirmed', credit_amount: 300, reference: expect.stringMatching(/^RINV\/\d{4}\/\d{5}$/) }] });
    const credit = await req('GET', `/billing/families/${f}/credit?currency=USD`, 'owner');
    expect(credit.status).toBe(200); expect(credit.json).toMatchObject({ balance: 300, lots: [{ source_type: 'credit_note', source_id: noteId, invoice_id: id, balance: 300 }] });
    // Linked refund from that lot: owner approves for admin, admin records with the same one-time code.
    const key = crypto.randomUUID(), lot = credit.json.lots[0].id as string;
    const approval = await req('POST', '/billing/refund-approvals', 'owner', { ...facts, idempotency_key: key, credit_lot_id: lot });
    expect(approval.status).toBe(200);
    const refund = await req('POST', '/billing/refunds', 'admin', { approval_id: approval.json.approval_id, idempotency_key: key });
    expect(refund.status).toBe(200);
    expect((await req('GET', `/billing/families/${f}/credit?currency=USD`, 'owner')).json.balance).toBe(0);
  });
  it('دوت 11:43 م (نقطة ٣): تعارض الرقم (فهرس فريد) بيتعاد عليه بمحاولة جديدة بترتيب جديد', async () => {
    const { f, id } = await invoice((await createCard('+12025550170')).family.id);
    const pay = await req('POST', '/billing/payments', 'admin', { family_id: f, amount: 1000, currency: 'USD', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, allocations: [{ invoice_id: id, amount: 1000 }] });
    expect(pay.status).toBe(200);
    const note = await req('POST', '/billing/credit-notes', 'admin', { invoice_id: id, amount: 300, currency: 'USD', reason_code: 'service_cancelled', idempotency_key: crypto.randomUUID() });
    expect(note.status).toBe(200);
    // نفس اللحظة اللي حد تاني حجز فيها نفس الرقم: أول batch بيرجع خطأ الفهرس الفريد على (journal,reference) — الـ batch كله بيترفض.
    const real = env.DB;
    let batches = 0;
    const losingOnce = new Proxy(real as unknown as Record<string, unknown>, { get: (t, k) => {
      const v = (t as Record<string, unknown>)[k as string];
      if (k !== 'batch') return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      return async (stmts: unknown[]) => { if (++batches === 1) throw new Error('UNIQUE constraint failed: credit_notes.journal, credit_notes.reference'); return (real as unknown as { batch(s: unknown[]): Promise<unknown> }).batch(stmts); };
    } });
    const confirmed = await req('POST', `/billing/credit-notes/${note.json.credit_note_id}/confirm`, 'owner', {}, { DB: losingOnce as never });
    expect(confirmed.status, JSON.stringify(confirmed.json) + ' batches=' + batches).toBe(200);
    expect(batches).toBe(2); // محاولة فشلت بتعارض الرقم + محاولة تانية نجحت
    expect(confirmed.json).toMatchObject({ credit_note_id: note.json.credit_note_id, credit_amount: 300 });
    expect((await req('GET', `/billing/invoices/${id}/credit`, 'admin')).json.notes[0].reference).toMatch(/^RINV\/\d{4}\/\d{5}$/);
  });
  it('an invoice with a confirmed credit note or an applied credit cannot be voided', async () => {
    // Gemini 34: الإلغاء كان بيمشي على OPEN_STATES ويسيب الرصيد/الإشعار معلق على فاتورة ملغاة.
    // (أ) فاتورة مدفوعة نقدًا + إشعار دائن مؤكد: حارس عكس الدفعة بيوقفها الأول — رسالة التصحيح.
    const { f, id } = await invoice((await createCard('+12025550153')).family.id);
    const pay = await req('POST', '/billing/payments', 'admin', { family_id: f, amount: 1000, currency: 'USD', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, allocations: [{ invoice_id: id, amount: 1000 }] });
    expect(pay.status).toBe(200);
    const note = await req('POST', '/billing/credit-notes', 'admin', { invoice_id: id, amount: 300, currency: 'USD', reason_code: 'correction', idempotency_key: crypto.randomUUID() });
    expect((await req('POST', `/billing/credit-notes/${note.json.credit_note_id}/confirm`, 'owner', {})).status).toBe(200);
    const voided = await retire(id);
    expect(voided.status).toBe(409);
    expect(voided.json.error.message).toContain('اعكس الدفعة الأول');
    expect((await env.DB.prepare('SELECT status FROM invoices WHERE id=?1').bind(id).first<{ status: string }>())!.status).toBe('paid');
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM payment_reversals').first<{ n: number }>()).toEqual({ n: 0 });
    // (ب) فاتورة مش مدفوعة نقديًا خالص: إشعار دائن بيقلل الدين نفسه (debt_reduction) — مفيش دفعة تتلغي،
    // فالحارس الجديد هو اللي لازم يوقف الإلغاء.
    const second = await invoice((await createCard('+12025550154')).family.id);
    const note2 = await req('POST', '/billing/credit-notes', 'admin', { invoice_id: second.id, amount: 400, currency: 'USD', reason_code: 'correction', idempotency_key: crypto.randomUUID() });
    expect(note2.status).toBe(200);
    const conf2 = await req('POST', `/billing/credit-notes/${note2.json.credit_note_id}/confirm`, 'owner', {});
    expect(conf2.status).toBe(200);
    const blocked = await retire(second.id);
    expect(blocked.status).toBe(409);
    expect(blocked.json.error.message).toContain('إشعار دائن مؤكد');
    expect((await env.DB.prepare('SELECT status FROM invoices WHERE id=?1').bind(second.id).first<{ status: string }>())!.status).not.toBe('void');
    // FIN-47: القايمة بترجع النقدي (صفر هنا) والمسدد (٤٠٠ إشعار) منفصلين، والمستند بيقول نفس الكلام.
    const rows = await req('GET', '/billing/invoices?family_id=' + second.f, 'admin');
    expect(rows.status).toBe(200);
    expect((rows.json.rows as Record<string, unknown>[])[0]).toMatchObject({ id: second.id, paid_amount: 0, settled: 400 });
    const doc = await req('GET', `/billing/invoices/${second.id}/document`, 'owner');
    expect(doc.status).toBe(200);
    expect(doc.json).toMatchObject({ paid_amount: 0, credit_applied: 0, credit_note_reduction: 400 });
  });
  it('م214: the document of a voided invoice reports how much cash went back to the family as credit, and nothing for an unpaid one', async () => {
    await active('payment_reversal', 'journal_reversal');
    const paidOne = await invoice((await createCard('+12025550155')).family.id);
    const pay = await req('POST', '/billing/payments', 'admin', { family_id: paidOne.f, amount: 1000, currency: 'USD', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, allocations: [{ invoice_id: paidOne.id, amount: 1000 }] });
    expect(pay.status).toBe(200);
    // الخيار أ: الدفعة تتعكس الأول (رصيد للأسرة)، وبعدها الإرجاع لمسودة هو اللي بيحوّل الفاتورة لملغاة.
    expect((await reverse(pay.json.payment_id as string, 'to_credit')).status).toBe(200);
    const voided = await retire(paidOne.id);
    expect(voided.status).toBe(200);
    const doc = await req('GET', `/billing/invoices/${paidOne.id}/document`, 'owner');
    expect(doc.json).toMatchObject({ invoice: { status: 'void' }, remaining: 0, paid_amount: 0, returned_as_credit: 1000 });
    const unpaid = await invoice((await createCard('+12025550156')).family.id);
    expect((await retire(unpaid.id)).status).toBe(200);
    expect((await req('GET', `/billing/invoices/${unpaid.id}/document`, 'owner')).json).toMatchObject({ returned_as_credit: 0 });
    const open = await invoice((await createCard('+12025550157')).family.id);
    expect((await req('GET', `/billing/invoices/${open.id}/document`, 'owner')).json.returned_as_credit).toBeNull();
  });
  it('م216: a sealed cash correction is not promised as family credit — the void sentence counts only the to_credit part', async () => {
    await active('payment_reversal', 'journal_reversal');
    // فاتورة EGP 1000: دفعة 200 اتعملها تصحيح نقدي قبل الإلغاء + دفعة 300 لسه حية بترجع رصيد عند الإلغاء.
    const one = await invoice((await createCard('+12025550158')).family.id, 'EGP');
    const payA = await req('POST', '/billing/payments', 'admin', { family_id: one.f, amount: 200, currency: 'EGP', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, allocations: [{ invoice_id: one.id, amount: 200 }] });
    expect(payA.status).toBe(200);
    const payB = await req('POST', '/billing/payments', 'admin', { family_id: one.f, amount: 300, currency: 'EGP', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, allocations: [{ invoice_id: one.id, amount: 300 }] });
    expect(payB.status).toBe(200);
    // المسجل مش هو اللي بيعكس: الإداري سجّل، المالك بيصحح نقدي (بيطلع إيصال عكس بس مفيش رصيد أسرة).
    const rev = await req('POST', '/billing/payment-reversals', 'owner', { payment_id: payA.json.payment_id as string, currency: 'EGP', mode: 'cash_correction', reason_code: 'correction', reversal_reason: 'تصحيح قيد نقدي سابق للإلغاء', idempotency_key: crypto.randomUUID() });
    expect(rev.status).toBe(200);
    // عكس مؤكد على فاتورة تانية تمامًا: ميُسرّبش ولا مليم لجملة الفاتورة الأولى.
    const two = await invoice((await createCard('+12025550159')).family.id, 'EGP');
    const payC = await req('POST', '/billing/payments', 'admin', { family_id: two.f, amount: 700, currency: 'EGP', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, allocations: [{ invoice_id: two.id, amount: 700 }] });
    expect(payC.status).toBe(200);
    expect((await reverse(payC.json.payment_id as string, 'to_credit', 'EGP')).status).toBe(200);
    expect((await retire(two.id)).status).toBe(200);
    // إلغاء الفاتورة الأولى: دفعة الـ300 بس هي اللي بترجع كرصيد. الاستعلام المكسور كان بيجمع 500.
    expect((await reverse(payB.json.payment_id as string, 'to_credit', 'EGP')).status).toBe(200);
    const voided = await retire(one.id);
    expect(voided.status).toBe(200);
    const doc = await req('GET', `/billing/invoices/${one.id}/document`, 'owner');
    expect(doc.status).toBe(200);
    expect(doc.json).toMatchObject({ invoice: { status: 'void' } });
    expect(doc.json.returned_as_credit).toBe(300);
    // نصّ بانّي الصورة على نفس شكل حمولة المستند ده (status void + currency EGP + returned_as_credit) في
    // src/web/__tests__/invoice-image.test.tsx — بانّي الصورة تحت src/**/ui/** ومستبعد من tsconfig الوركر فميصحش يتستورد هنا.
  });
  it('م218: QA-Fin-11 fixture — a to_credit part and a later cash-corrected part on one voided invoice shows exactly the to_credit amount (not hidden)', async () => {
    await active('payment_reversal', 'journal_reversal');
    const inv = await invoice((await createCard('+12025550160')).family.id);
    const pay = async (amount: number) => { const r = await req('POST', '/billing/payments', 'admin', { family_id: inv.f, amount, currency: 'USD', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, allocations: [{ invoice_id: inv.id, amount }] }); expect(r.status).toBe(200); return r.json.payment_id as string; };
    const reverse = async (payment_id: string, mode: string) => { const r = await req('POST', '/billing/payment-reversals', 'owner', { payment_id, currency: 'USD', mode, reason_code: 'correction', reversal_reason: 'سبب مكتوب للاختبار م218', idempotency_key: crypto.randomUUID() }); expect(r.status).toBe(200); };
    await reverse(await pay(1000), 'to_credit');
    await reverse(await pay(1000), 'cash_correction');
    expect((await retire(inv.id)).status).toBe(200);
    const doc = await req('GET', `/billing/invoices/${inv.id}/document`, 'owner');
    expect(doc.status).toBe(200);
    expect(doc.json.returned_as_credit).toBe(1000);
  });
  it('م218: credit moved in two separate to_credit reversals may legitimately exceed the invoice total and is still shown', async () => {
    await active('payment_reversal', 'journal_reversal');
    const inv = await invoice((await createCard('+12025550161')).family.id);
    for (let i = 0; i < 2; i++) {
      const r = await req('POST', '/billing/payments', 'admin', { family_id: inv.f, amount: 1000, currency: 'USD', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, allocations: [{ invoice_id: inv.id, amount: 1000 }] });
      expect(r.status).toBe(200);
      expect((await req('POST', '/billing/payment-reversals', 'owner', { payment_id: r.json.payment_id as string, currency: 'USD', mode: 'to_credit', reason_code: 'correction', reversal_reason: 'سبب مكتوب للاختبار م218', idempotency_key: crypto.randomUUID() })).status).toBe(200);
    }
    expect((await retire(inv.id)).status).toBe(200);
    expect((await req('GET', `/billing/invoices/${inv.id}/document`, 'owner')).json.returned_as_credit).toBe(2000);
  });
  it('a draft note can be cancelled, and cancel replays', async () => {
    const { id } = await invoice((await createCard('+12025550152')).family.id);
    const note = await req('POST', '/billing/credit-notes', 'admin', { invoice_id: id, amount: 100, currency: 'USD', reason_code: 'correction', idempotency_key: crypto.randomUUID() });
    expect(note.status).toBe(200);
    for (let i = 0; i < 2; i++) expect((await req('POST', `/billing/credit-notes/${note.json.credit_note_id}/cancel`, 'owner', {})).status).toBe(200);
    expect((await req('GET', `/billing/invoices/${id}/credit`, 'owner')).json.notes).toEqual([expect.objectContaining({ status: 'cancelled' })]);
  });
});
