// بوابات صفحات المحاسب (QA 5 ديسمبر): على الصلاحية مش على اسم الدور.
import { describe, expect, it } from 'vitest';
import { ROLE_GRANTS } from '../../contracts/permissions';
import type { Role } from '../../contracts/types';
import { canOpenPage } from '../access';
import type { Me } from '../api';

const me = (role: Role): Me => ({ user: { id: 'u_test', name: 'اسم تجريبي', username: 'fictional', role, totp_enabled: true, mfa_required: false }, permissions: Object.keys(ROLE_GRANTS[role]) });

describe('المحاسب — بوابات الصفحات على الصلاحيات', () => {
  it('شاشة المصروفات بتفتح للمحاسب (billing.recordPayment = all)', () => {
    expect(canOpenPage(me('accountant'), 'expenses')).toBe(true);
  });
  it('شاشة المرتبات (إدارة) لسه مقفولة للمحاسب لأنه مالوش payroll.manage، ومفتوحة للمالك', () => {
    expect(canOpenPage(me('accountant'), 'payroll')).toBe(false);
    expect(canOpenPage(me('owner'), 'payroll')).toBe(true);
  });
  it('قرار 5 ديسمبر (4-0): دليل الحسابات وأسعار الصرف بيفتحوا للمحاسب، ومخفيين عن باقي الأدوار', () => {
    for (const page of ['ledgerAccounts', 'exchangeRates'] as const) {
      expect(canOpenPage(me('accountant'), page)).toBe(true);
      expect(canOpenPage(me('owner'), page)).toBe(true);
      for (const r of ['admin', 'teacher', 'coordinator', 'sales', 'marketing'] as const) expect(canOpenPage(me(r), page)).toBe(false);
    }
  });
  it('صفحة تقارير الحسابات وإقفال الشهر بتفتح للمحاسب، ومقفولة لدور مالوش الصلاحية', () => {
    expect(canOpenPage(me('accountant'), 'ledgerReports')).toBe(true);
    expect(canOpenPage(me('owner'), 'ledgerReports')).toBe(true);
    expect(canOpenPage(me('sales'), 'ledgerReports')).toBe(false);
  });
});
