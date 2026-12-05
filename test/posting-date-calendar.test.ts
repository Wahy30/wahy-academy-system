// QA 5 ديسمبر: تاريخ مستحيل (31/02/2026) كان بيعدي ويكتب في الدفاتر — الصيغة كانت بتتفحص بس مش وجود اليوم.
import { describe, expect, it } from 'vitest';
import { date } from '../src/modules/billing/ledger-common';

describe('posting date must be a real calendar day', () => {
  it('accepts real days, including leap day', () => {
    expect(date('2026-12-05')).toBe('2026-12-05');
    expect(date('2028-02-29')).toBe('2028-02-29');
    expect(date('2026-02-28')).toBe('2026-02-28');
  });
  it('rejects days that do not exist with a readable Arabic reason', () => {
    expect(() => date('2026-02-31')).toThrow(/مش موجود في التقويم/);
    expect(() => date('2026-04-31')).toThrow(/مش موجود في التقويم/);
    expect(() => date('2026-02-29')).toThrow(/مش موجود في التقويم/);
    expect(() => date('2026-13-01')).toThrow();
    expect(() => date('05/12/2026')).toThrow();
  });
});
