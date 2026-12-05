// Master plan M6: financial account catalog over HTTP. Fictional data, local D1 only.
import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { req, resetFamilies } from './support/families-harness';
beforeAll(async () => { await resetFamilies(); });

// الرقم المحاسبي إلزامي من 5:43 ص؛ كل حساب اختباري بياخد رقم فريد
let n = 9000;
const make = (code: string, label = 'حساب تجريبي', account_type = 'asset', number = String(++n)) => ({ code, label, account_type, active: true, number });
describe('ledger account catalog routes', () => {
  // قرار 5 ديسمبر 2026 (تصويت 4-0): المحاسب يقرأ دليل الحسابات، والكتابة والإعدادات للمالك بس.
  it('المحاسب يقرأ الدليل (200) وأي كتابة ترد 403، والإدارة لسه مقفولة', async () => {
    // المحاسب بيتخزن في role_key (العمود القديم role بيفضل coordinator) — زي ما بيحصل في الإنتاج.
    await env.DB.prepare("INSERT OR REPLACE INTO users(id,name,username,password_hash,role,role_key,active,created_at,updated_at) VALUES('u_accountant','Fake accountant','u_accountant','x','coordinator','accountant',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')").run();
    expect((await req('GET', '/billing/ledger/accounts', 'accountant')).status).toBe(200);
    expect((await req('POST', '/billing/ledger/accounts', 'accountant', make('wallet_acc'))).status).toBe(403);
    expect((await req('GET', '/billing/ledger/accounts', 'admin')).status).toBe(403);
  });
  it.each(['admin', 'sales', 'teacher'] as const)('%s cannot read or write the catalog', async (role) => {
    expect((await req('GET', '/billing/ledger/accounts', role)).status).toBe(403);
    expect((await req('POST', '/billing/ledger/accounts', role, make('wallet_x'))).status).toBe(403);
  });
  it('owner lists the seeded accounts, adds a wallet, edits its label, switches it off, and bad input is refused', async () => {
    const list = await req('GET', '/billing/ledger/accounts', 'owner');
    expect(list.status).toBe(200);
    const codes = list.json.accounts.map((a: { code: string }) => a.code);
    expect(codes).toEqual(expect.arrayContaining(['cash', 'bank', 'gateway']));
    expect(codes).not.toContain('wallet_x');
    const created = await req('POST', '/billing/ledger/accounts', 'owner', make('wallet_x', 'محفظة فودافون'));
    expect(created.status).toBe(200);
    const id = created.json.account_id as string;
    const row = (await req('GET', '/billing/ledger/accounts', 'owner')).json.accounts.find((a: { code: string }) => a.code === 'wallet_x');
    expect(row).toMatchObject({ account_id: id, label: 'محفظة فودافون', account_type: 'asset', active: true });
    expect((await req('POST', '/billing/ledger/accounts', 'owner', make('wallet_x'))).status).toBe(409);
    expect((await req('POST', '/billing/ledger/accounts', 'owner', { ...make('bad_type'), account_type: 'nonsense' })).status).toBe(400);
    expect((await req('POST', '/billing/ledger/accounts', 'owner', { ...make('extra_field'), extra: 1 })).status).toBe(400);
    const upd = (b: Record<string, unknown>) => req('POST', `/billing/ledger/accounts/${id}`, 'owner', b);
    expect((await upd({ label: 'محفظة فودافون كاش', active: false, expected_updated_at: 'stale' })).status).toBe(409);
    expect((await upd({ label: 'محفظة فودافون كاش', active: false, expected_updated_at: row.updated_at })).status).toBe(200);
    const after = (await req('GET', '/billing/ledger/accounts', 'owner')).json.accounts.find((a: { code: string }) => a.code === 'wallet_x');
    expect(after).toMatchObject({ label: 'محفظة فودافون كاش', active: false });
    expect((await upd({ label: 'x', active: false, expected_updated_at: row.updated_at })).status).toBe(409);
  });
  it('بند ٦: رقم الحساب ٤ أرقام إنجليزي بالظبط، وأي مسافة أو حرف أو طول مختلف بيترفض من غير trim صامت', async () => {
    const post = (number: unknown) => req('POST', '/billing/ledger/accounts', 'owner', { code: 'wallet_trim_' + String(++n), label: 'محفظة تجريبية', account_type: 'asset', active: true, number });
    const spaced = await post('2040 ');
    expect(spaced.status).toBe(400);
    expect(String(spaced.json.error?.message ?? spaced.json.message ?? '')).toContain('٤ أرقام');
    expect((await post(' 2040')).status).toBe(400);
    expect((await post('20400')).status).toBe(400);
    expect((await post('204')).status).toBe(400);
    expect((await post('٢٠٤٠')).status).toBe(400);
    expect((await post(2040)).status).toBe(400);
  });
});

describe('0144: الأسماء عربي في البيانات نفسها', () => {
  it('الحسابات المخزّنة أسماؤها عربي في الداتا (مش mapping في الواجهة)، والكود والنوع ما اتغيروش', async () => {
    const stored = (await env.DB.prepare("SELECT code,label,account_type,number FROM ledger_accounts WHERE code IN ('cash','receivable','tuition','teacher_pay','fx_difference') ORDER BY code").all<{ code: string; label: string; account_type: string; number: string }>()).results;
    const byCode = new Map(stored.map((r) => [r.code, r]));
    expect(byCode.get('cash')).toMatchObject({ label: 'النقدية', account_type: 'asset', number: '1010' });
    expect(byCode.get('receivable')).toMatchObject({ label: 'مدينو الرسوم الدراسية (الأسر)', account_type: 'asset' });
    expect(byCode.get('tuition')).toMatchObject({ label: 'إيرادات الرسوم الدراسية', account_type: 'revenue', number: '4010' });
    expect(byCode.get('teacher_pay')).toMatchObject({ label: 'مرتبات المدرسين', account_type: 'expense' });
    expect(byCode.get('fx_difference')).toMatchObject({ label: 'أرباح وخسائر فروق العملة', account_type: 'expense' });
    // شاشة بتقرا من الداتا لوحدها (بدون خريطة الواجهة) لازم تطلع عربي
    const rows = (await req('GET', '/billing/ledger/accounts', 'owner')).json.accounts as { code: string; label: string }[];
    expect(rows.find((r) => r.code === 'cash')!.label).toBe('النقدية');
    expect(rows.some((r) => /^[A-Za-z ]+$/.test(r.label))).toBe(false);
  });
});

describe('أسماء فئات المصروفات عربي على حدود الاستجابة (البيانات إنجليزي)', () => {
  it('قوائم فئات المصروفات (شاشة المصروفات وشاشة المرتبات) بترجع عربي', async () => {
    for (const path of ['/billing/expense-categories', '/billing/payroll/categories']) {
      const rows = (await req('GET', path, 'owner')).json.rows as { code: string; label: string }[];
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.some((r) => /^[A-Za-z ]+$/.test(r.label))).toBe(false);
      expect(rows.find((r) => r.code === 'teacher_pay')!.label).toBe('مرتبات المدرسين');
    }
  });
});

describe('0143: الرقم المحاسبي على الحساب', () => {
  it('كل حساب معروف بيرجع رقمه المحاسبي، والحساب الجديد من غير رقم بيرجع null (الشاشة بتعرض «غير متاح»)', async () => {
    const rows = (await req('GET', '/billing/ledger/accounts', 'owner')).json.accounts as { code: string; number: string | null }[];
    const byCode = new Map(rows.map((r) => [r.code, r.number]));
    expect(byCode.get('cash')).toBe('1010');
    expect(byCode.get('bank')).toBe('1020');
    expect(byCode.get('gateway')).toBe('1030');
    expect(byCode.get('receivable')).toBe('1040');
    expect(byCode.get('fx_clearing')).toBe('1050');
    expect(byCode.get('salary_payable')).toBe('2010');
    expect(byCode.get('tuition')).toBe('4010');
    expect(byCode.get('teacher_pay')).toBe('5010');
    // الأرقام فريدة: مفيش رقم متكرر بين حسابين
    const numbers = rows.map((r) => r.number).filter((n): n is string => !!n);
    expect(new Set(numbers).size).toBe(numbers.length);
    // شجرة الحسابات كلها بأرقام: مفيش حساب من البذور من غير رقم (قرار 5:43 ص)
    const seeded = ['cash','bank','gateway','fx_clearing','receivable','salary_payable','expense_payable','tax_payable','family_credit','opening_equity','owner_current','tuition','returns','discount','registration','courses','training','materials','other_income','teacher_pay','admin_pay','ads','commissions','other_expense','gateway_fees','fx_difference','marketing','bonuses','charity','software','tax'];
    expect(seeded.filter((c) => !byCode.get(c))).toEqual([]);
    expect(byCode.get('discount')).toBe('4030');
    expect(byCode.get('other_income')).toBe('4070');
    expect(byCode.get('materials')).toBe('4060');
    expect(byCode.get('training')).toBe('5130');
    expect(byCode.get('tax')).toBe('5120');
    expect(byCode.get('fx_difference')).toBe('5070');
  });
});

describe('ترتيب الحسابات بالرقم تصاعدي', () => {
  it('القايمة بترجع مرتبة بالرقم، والأول 1010', async () => {
    const rows = (await req('GET', '/billing/ledger/accounts', 'owner')).json.accounts as { number: string | null }[];
    const numbers = rows.map((r) => r.number).filter((n): n is string => !!n);
    expect(numbers[0]).toBe('1010');
    expect([...numbers].sort()).toEqual(numbers);
  });
});

describe('رقم الحساب المحاسبي إلزامي وفريد عند الإنشاء', () => {
  it('من غير رقم ← 400، برقم مكرر ← 409، برقم صالح ← الحساب بيتعمل بالرقم', async () => {
    expect((await req('POST', '/billing/ledger/accounts', 'owner', { code: 'wallet_nonum', label: 'من غير رقم', account_type: 'asset', active: true })).status).toBe(400);
    expect((await req('POST', '/billing/ledger/accounts', 'owner', { code: 'wallet_badnum', label: 'رقم غلط', account_type: 'asset', active: true, number: 'abc' })).status).toBe(400);
    expect((await req('POST', '/billing/ledger/accounts', 'owner', { code: 'wallet_dup', label: 'مكرر', account_type: 'asset', active: true, number: '1010' })).status).toBe(409);
    const ok = await req('POST', '/billing/ledger/accounts', 'owner', { code: 'wallet_ok', label: 'محفظة برقم', account_type: 'asset', active: true, number: '1110' });
    expect(ok.status).toBe(200);
    const row = (await req('GET', '/billing/ledger/accounts', 'owner')).json.accounts.find((a: { code: string }) => a.code === 'wallet_ok');
    expect(row).toMatchObject({ number: '1110', label: 'محفظة برقم' });
  });
});

describe('M7 cash-type accounts', () => {
  it('owner creates a cash-type wallet; admin can read the cash-type list; sales cannot; liabilities cannot be cash-type', async () => {
    const created = await req('POST', '/billing/ledger/accounts', 'owner', { ...make('wallet_m7', 'محفظة M7'), is_cash_type: true });
    expect(created.status).toBe(200);
    await req('POST', '/billing/ledger/accounts', 'owner', make('plain_m7', 'حساب عادي'));
    const codes = (await req('GET', '/billing/ledger/cash-accounts', 'admin')).json.accounts.map((a: { code: string }) => a.code);
    expect(codes).toEqual(expect.arrayContaining(['cash', 'bank', 'gateway', 'wallet_m7']));
    expect(codes).not.toContain('plain_m7');
    expect(codes).not.toContain('receivable');
    expect((await req('GET', '/billing/ledger/cash-accounts', 'sales')).status).toBe(403);
    expect((await req('POST', '/billing/ledger/accounts', 'owner', { ...make('liab_m7', 'x', 'liability'), is_cash_type: true })).status).toBe(400);
    expect((await req('POST', '/billing/ledger/accounts', 'owner', { ...make('bad_m7'), is_cash_type: 'yes' })).status).toBe(400);
    const listed = (await req('GET', '/billing/ledger/accounts', 'owner')).json.accounts;
    expect(listed.find((a: { code: string }) => a.code === 'wallet_m7')).toMatchObject({ is_cash_type: true });
    expect(listed.find((a: { code: string }) => a.code === 'plain_m7')).toMatchObject({ is_cash_type: false });
  });
});
