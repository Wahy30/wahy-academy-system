// تصدير حركات الدفتر: كل الحركات المطابقة للفلاتر (مش المعروض بس)، Excel و CSV بس، بصلاحية تصدير لوحدها.
import { beforeAll, describe, expect, it } from 'vitest';
import { active, env, invoice, run } from './support/accounting-review-2';
import { createCard, frt, req, resetFamilies } from './support/families-harness';
import { call } from './support/harness';
import { ulid } from '../src/shared/ulid';

beforeAll(async () => { await resetFamilies(); await active('invoice', 'payment'); });

const base = 'kind=trial_balance&currency=USD&period_start=2000-01-01&period_end=2099-12-31';
// التصدير بيرجّع ملف (CSV/XLSX) مش JSON، فبنقرا الـResponse نفسه.
const raw = (q = '', format = 'csv') => call(frt, 'GET', `/api/billing/ledger/reports/export?${base}&format=${format}${q}`, { role: 'owner' });
const csv = (q = '') => raw(q, 'csv');

describe('ledger export', () => {
  it('refuses roles without the export permission', async () => {
    for (const role of ['sales', 'marketing', 'coordinator', 'teacher'] as const) {
      expect((await req('GET', `/billing/ledger/reports/export?${base}&format=csv`, role)).status, role).toBe(403);
    }
  });

  it('rejects an unknown format and unknown query fields', async () => {
    expect((await req('GET', `/billing/ledger/reports/export?${base}&format=pdf`, 'owner')).status).toBe(400);
    expect((await req('GET', `/billing/ledger/reports/export?${base}&format=csv&x=1`, 'owner')).status).toBe(400);
    expect((await req('GET', '/billing/ledger/reports/export?kind=nope&currency=USD&period_end=2026-12-31&format=csv', 'owner')).status).toBe(400);
  });

  it('exports every matching movement as CSV, with business headers and a totals row', async () => {
    await invoice((await createCard('+12025550901')).family.id);
    const r = await csv();
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).toContain('التاريخ,رقم القيد,كود الحساب,اسم الحساب,البيان,المرجع,مدين,دائن,العملة');
    expect(text).toContain('الإجماليات');
    expect(text).toContain('1040'); // كود حساب المدينين
    expect(text).toContain('إيرادات الرسوم الدراسية'); // اسم الحساب بلغة العمل
    // الحركات بتطلع كلها من غير سقف العرض (٢٠٠ حركة في التقرير).
    const rows = text.trim().split('\r\n').length;
    expect(rows).toBeGreaterThanOrEqual(3); // العنوان + حركتين + الإجماليات
  });

  it('exports a real xlsx file', async () => {
    const r = await raw('', 'xlsx');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('spreadsheetml');
    expect(r.headers.get('content-disposition')).toContain('attachment');
    const bytes = new Uint8Array(await r.arrayBuffer());
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it('export matches the report totals for the same filters', async () => {
    const rep = await req('GET', `/billing/ledger/reports?${base}`, 'owner');
    const r = await csv();
    const lines = (await r.text()).trim().split('\r\n');
    const totals = lines[lines.length - 1]!.split(',');
    expect(Number(totals[6])).toBe(rep.json.total.debit);
    expect(Number(totals[7])).toBe(rep.json.total.credit);
  });

  it('keeps a formula-looking text cell from running in Excel', async () => {
    // «كود الحساب» بيجي من ledger_accounts.number — نكتب فيه قيمة تبدأ بـ= ونتأكد إنها بتتصدّر كنص.
    await env.DB.prepare("UPDATE ledger_accounts SET number = '=cmd|x' WHERE code = 'receivable'").run();
    try {
      const r = await csv();
      expect(r.status).toBe(200);
      const txt = await r.text();
      expect(txt).toContain("'=cmd|x");
      expect(txt).not.toContain(',=cmd|x,'); // الخلية اللي بادئة بـ= بتطلع نص مش صيغة
    } finally {
      await env.DB.prepare("UPDATE ledger_accounts SET number = NULL WHERE code = 'receivable'").run();
    }
  });
});
