import { expect, it } from 'vitest';
import { parseHash } from '../hash-route';
// QA 5 ديسمبر: الروابط القديمة /invoices و/payments لازم توصل لصفحة الحسابات مش للرئيسية.
it('opens billing for the old invoices and payments links', () => {
  expect(parseHash('#/invoices')?.page).toBe('billing');
  expect(parseHash('#/payments')?.page).toBe('billing');
  expect(parseHash('#/invoices?tab=payments')?.args).toEqual({ tab: 'payments' });
  expect(parseHash('#/unknown-page')).toBeNull();
});
