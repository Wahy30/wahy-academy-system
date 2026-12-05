// دفعة أسباب الرفض (خريطة باحث أودو، قرار أحمد 4 Dec 2026): كل رفض بيتأكد بالسبب بالاسم من HTTP.
// ledger-posting / ledger-api / ledger-periods / credit-notes / ledger-common. بيانات وهمية.
import { beforeAll, describe, expect, it } from 'vitest';
import { active, invoice, late } from './support/accounting-review-2';
import { createCard, req, resetFamilies } from './support/families-harness';

beforeAll(async () => { await resetFamilies(); await active('invoice', 'payment', 'credit_note'); });

type Err = { error: { code: string; message: string; reason?: string; field?: string } };
const body = (r: { json: Err }) => r.json;

describe('أسباب الرفض في مسارات دفتر الأستاذ', () => {
  it('periods: صيغة شهر غلط ← field_invalid_format والحقل period', async () => {
    const r = await req('POST', '/billing/ledger/periods/26-12/lock', 'owner', { action: 'close', expected_version: 0, expected_locked: false });
    expect(r.status).toBe(400);
    const e = body(r);
    expect(e.error.reason).toBe('field_invalid_format');
    expect(e.error.field).toBe('period');
  });

  it('periods: فتح من غير سبب ← field_required والحقل reason', async () => {
    const r = await req('POST', '/billing/ledger/periods/2026-12/lock', 'owner', { action: 'reopen', expected_version: 0, expected_locked: true });
    expect(r.status).toBe(400);
    const e = body(r);
    expect(e.error.reason).toBe('field_required');
    expect(e.error.field).toBe('reason');
  });

  it('periods: سبب فتح بصيغة مش مقبولة ← field_invalid_format والحقل reason', async () => {
    const r = await req('POST', '/billing/ledger/periods/2026-12/lock', 'owner', { action: 'reopen', reason: '  ', expected_version: 0, expected_locked: true });
    expect(r.status).toBe(400);
    const e = body(r);
    expect(e.error.reason).toBe('field_invalid_format');
    expect(e.error.field).toBe('reason');
  });

  it('ledger accounts: حقل غير معروف ← field_unknown', async () => {
    const r = await req('POST', '/billing/ledger/accounts', 'owner', { code: 'zz_test', label: 'حساب تجريبي', account_type: 'asset', active: true, is_cash_type: false, number: '1999', extra: 1 });
    expect(r.status).toBe(400);
    expect((body(r)).error.reason).toBe('field_unknown');
  });
});

describe('أسباب الرفض في إشعارات الائتمان', () => {
  it('سبب غير متاح ← field_invalid_format والحقل reason_code', async () => {
    const { f, id } = await invoice((await createCard('+12025550193')).family.id);
    const r = await req('POST', '/billing/credit-notes', 'admin', { invoice_id: id, amount: 100, currency: 'USD', reason_code: 'not_a_real_reason', idempotency_key: crypto.randomUUID() });
    expect(r.status).toBe(400);
    const e = body(r);
    expect(e.error.reason).toBe('field_invalid_format');
    expect(e.error.field).toBe('reason_code');
    expect(f).toBeTruthy();
  });

  it('مبلغ أكبر من إجمالي الفاتورة ← insufficient_balance', async () => {
    const { id } = await invoice((await createCard('+12025550194')).family.id);
    const r = await req('POST', '/billing/credit-notes', 'admin', { invoice_id: id, amount: 999_999, currency: 'USD', reason_code: 'correction', idempotency_key: crypto.randomUUID() });
    expect(r.status).toBe(400);
    const e = body(r);
    expect(e.error.reason).toBe('insufficient_balance');
    expect(e.error.field).toBe('amount');
    expect(late).toBeTruthy();
  });
});

// QA 5 ديسمبر: المفاتيح الصح للتخصيص جوه الدفعة، والرفض لما التخصيص يعدّي المتبقي.
describe('أسباب الرفض في تسجيل الدفعات', () => {
  it('تخصيص أكبر من المتبقي ← conflict و amount_exceeds_due', async () => {
    const { f, id } = await invoice((await createCard('+12025550195')).family.id);
    const r = await req('POST', '/billing/payments', 'admin', { family_id: f, amount: 1500, currency: 'USD', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, allocations: [{ invoice_id: id, amount: 1500 }] });
    const e = body(r);
    expect(e.error.code).toBe('conflict');
    expect(e.error.reason).toBe('amount_exceeds_due');
    expect(r.status).toBe(409);
  });
  // قرار أحمد 5 ديسمبر: الباقي غير المخصص مش مدعوم، فالرفض بيقول البديل المسموح بدل رسالة صيغة عامة.
  it('مجموع التخصيصات أقل من مبلغ الدفعة ← 400 amount_exceeds_due على allocations', async () => {
    const { f, id } = await invoice((await createCard('+12025550197')).family.id);
    const r = await req('POST', '/billing/payments', 'admin', { family_id: f, amount: 1500, currency: 'USD', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, allocations: [{ invoice_id: id, amount: 1000 }] });
    expect(r.status).toBe(400);
    expect(body(r).error.reason).toBe('allocation_total_mismatch');
    expect(body(r).error.field).toBe('allocations');
  });
  // عيب اتجاه (QA 5 ديسمبر): تخصيص أكبر من مبلغ الدفعة ≠ تخصيصات أقل من مبلغ الدفعة.
  it('تخصيص أكبر من مبلغ الدفعة ← 400 allocation_exceeds_payment', async () => {
    const { f, id } = await invoice((await createCard('+12025550198')).family.id);
    const r = await req('POST', '/billing/payments', 'admin', { family_id: f, amount: 200, currency: 'USD', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, allocations: [{ invoice_id: id, amount: 300 }] });
    expect(r.status).toBe(400);
    expect(body(r).error.reason).toBe('allocation_exceeds_payment');
    expect(body(r).error.field).toBe('allocations');
  });
  it('مفتاح تخصيص مش من العقد ← 400 field_unknown', async () => {
    const { f, id } = await invoice((await createCard('+12025550196')).family.id);
    const r = await req('POST', '/billing/payments', 'admin', { family_id: f, amount: 1000, currency: 'USD', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, lines: [{ invoice_id: id, amount: 1000 }] });
    expect(r.status).toBe(400);
    expect(body(r).error.reason).toBe('field_unknown');
  });
});
