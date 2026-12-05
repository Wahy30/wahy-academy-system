// قرار أحمد 5 ديسمبر: المتبقي في كشف الحساب مبيتقصّش بـMath.max. السالب (تخصيص أكتر من الإجمالي)
// بيظهر زي ما هو في السطر، وبيطلع سطر استثناء بالمبلغ والمرجع، ومبيخفّضش «المتبقي على الأسرة».
// التريجر billing_allocation_conflict بيمنع الحالة دي في القاعدة، فالاختبار على الحساب الصافي نفسه.
import { describe, expect, it } from 'vitest';
import { statementExceptions, totalsOf, type StatementInvoice } from '../src/modules/billing/family-statement';

const inv = (over: Partial<StatementInvoice> = {}): StatementInvoice => ({
  id: 'inv1', reference: 'INV/2026/00001', period_start: '2026-01-01', period_end: '2026-02-01',
  due_date: '2026-01-05', posted_on: '2026-01-01', currency: 'USD', total: 900, status: 'partial',
  cash: 0, credit: 0, allocated: 0, remaining: 0, ...over,
});

describe('سطور الاستثناء في كشف الحساب', () => {
  it('فاتورة مخصص لها أكتر من إجماليها ← سطر استثناء بالمبلغ الموجب والمرجع', () => {
    const rows = [inv({ allocated: 1200, remaining: -300 })];
    expect(statementExceptions(rows)).toEqual([{ code: 'over_allocated_invoice', invoice_id: 'inv1', reference: 'INV/2026/00001', amount: 300, currency: 'USD' }]);
  });
  it('مفيش سالب ← مفيش سطور استثناء', () => {
    expect(statementExceptions([inv({ allocated: 300, remaining: 600 })])).toEqual([]);
  });
  it('السالب مبيخفّضش المتبقي على الأسرة وبيتجمع في over_allocated', () => {
    const rows = [inv({ allocated: 1200, remaining: -300 }), inv({ id: 'inv2', reference: 'INV/2026/00002', allocated: 300, remaining: 600 })];
    const [t] = totalsOf(rows, [], []);
    expect(t!.invoiced).toBe(1800);
    expect(t!.remaining).toBe(600);
    expect(t!.over_allocated).toBe(300);
  });
  it('كل عملة لوحدها: سالب الجنيه ميدخلش في الدولار', () => {
    const rows = [inv({ allocated: 300, remaining: 600 }), inv({ id: 'inv3', reference: 'INV/2026/00003', currency: 'EGP', allocated: 1200, remaining: -300 })];
    const totals = totalsOf(rows, [], []);
    const usd = totals.find((t) => t.currency === 'USD')!, egp = totals.find((t) => t.currency === 'EGP')!;
    expect([usd.remaining, usd.over_allocated]).toEqual([600, 0]);
    expect([egp.remaining, egp.over_allocated]).toEqual([0, 300]);
  });
});
