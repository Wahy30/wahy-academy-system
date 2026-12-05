import { afterEach, expect, it } from 'vitest';
import { BILLING_PAGE_SIZE_DESKTOP, BILLING_PAGE_SIZE_MOBILE, billingPageSize } from '../../modules/billing/ui/client';
const width = (w: number) => Object.defineProperty(window, 'innerWidth', { value: w, configurable: true });
afterEach(() => width(1024));
// QA 5 ديسمبر: 25 صف على الموبايل و80 على الديسكتوب، والعداد في السيرفر على نفس الفلتر.
it('asks for 25 rows on a phone and 80 on a desktop', () => {
  width(390); expect(billingPageSize()).toBe(BILLING_PAGE_SIZE_MOBILE); expect(BILLING_PAGE_SIZE_MOBILE).toBe(25);
  width(1280); expect(billingPageSize()).toBe(BILLING_PAGE_SIZE_DESKTOP); expect(BILLING_PAGE_SIZE_DESKTOP).toBe(80);
  width(640); expect(billingPageSize()).toBe(BILLING_PAGE_SIZE_MOBILE);
  width(641); expect(billingPageSize()).toBe(BILLING_PAGE_SIZE_DESKTOP);
});
