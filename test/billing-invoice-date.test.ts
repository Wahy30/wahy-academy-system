// قرار 5 ديسمبر 2026: تاريخ الفاتورة عمود حقيقي وهو **تاريخ القيد** — تاريخ واحد فقط للمستند.
// ثلاث قواعد ملزمة: (1) القيود القديمة ما بتتحركش بعد الـbackfill، (2) الفترة المقفولة في المسودة بتزحزح تاريخ القيد
// مش بترفض الفاتورة، وتاريخ الفاتورة نفسه ما بيتغيّرش، (3) الفاتورة المُرحّلة تاريخها ثابت (تريجر على الجدول).
import { beforeAll, describe, expect, it } from 'vitest';
import { env, resetFamilies, ctx, admin, active, journal, stmt, run, jan, mar, close, reopen, receipt, issues } from './support/accounting-review-2';
import { record } from '../src/modules/billing/service';
import { createCard } from './support/families-harness';
import { ulid } from '../src/shared/ulid';
import { createInvoiceDraft } from '../src/modules/billing/invoice-drafts';
import { confirmInvoiceDraft } from '../src/modules/billing/invoice-lifecycle';

const at = jan.toISOString();
let seq = 0;

/** عميل fictional ببند واحد، ومسودة فاتورة بتاريخ فاتورة صريح (أو من غيره = النهاردة بتوقيت القاهرة). */
async function draft(invoiceDate?: string, now = jan) {
  const family = (await createCard('+1212555' + String(1000 + ++seq))).family.id;
  const teacher = ulid(), child = ulid(), sub = ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake date teacher','male',600,?2,?2)", teacher, at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake date child',?3,?3)", child, family, at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,'USD','2026-01-01','Africa/Cairo',?5,?5)", sub, child, family, teacher, at);
  const body: Record<string, unknown> = {
    family_id: family, period_start: '2026-01-01', period_end: '2026-02-01', due_date: '2026-01-05', currency: 'USD',
    discount: { mode: 'amount', value: 0 },
    lines: [{ subscription_id: sub, currency: 'USD', amount: 1000, discount: { mode: 'amount', value: 0 } }],
  };
  if (invoiceDate !== undefined) body.invoice_date = invoiceDate;
  const d = await createInvoiceDraft(ctx(admin, env.DB, now), body);
  return { draft_id: d.draft_id as string, family };
}

const issue = async (invoiceDate?: string, now = jan) => {
  const { draft_id, family } = await draft(invoiceDate, now);
  const r = await confirmInvoiceDraft(ctx(admin, env.DB, now), { draft_id });
  const row = await stmt('SELECT invoice_date,period_end FROM invoices WHERE id=?1', r.invoice_id).first<{ invoice_date: string | null; period_end: string }>();
  return { draft_id, family, invoice_id: r.invoice_id as string, posting_date: r.posting_date as string, shifted_from: r.shifted_from as string | null, row: row! };
};

/** نفس جملة الـbackfill الموجودة في migrations/0161_invoice_date.sql حرفيًا. */
const BACKFILL = `UPDATE invoices SET invoice_date = COALESCE(
  (SELECT MIN(j.posting_date) FROM journal_entries j
    WHERE j.source_type='invoice' AND j.source_id=invoices.id AND j.posting_kind='issue' AND j.status='posted'),
  period_end) WHERE invoice_date IS NULL`;

/** مجموع المدين/الدائن المُرحّل في شهر — نفس شرط اختيار ميزان المراجعة (j.status='posted' + posting_date في المدى). */
const monthTotals = (from: string, to: string) =>
  stmt("SELECT COALESCE(SUM(l.debit),0) AS debit, COALESCE(SUM(l.credit),0) AS credit FROM journal_lines l JOIN journal_entries j ON j.id=l.entry_id WHERE j.status='posted' AND j.currency='USD' AND j.posting_date>=?1 AND j.posting_date<=?2", from, to).first<{ debit: number; credit: number }>();

beforeAll(async () => { await resetFamilies(); await active('invoice', 'payment'); }, 120000);

describe('تاريخ الفاتورة = تاريخ القيد', () => {
  it('تاريخ الفاتورة الصريح هو اللي بيتسجل في دفتر اليومية، مش تاريخ النهاردة', async () => {
    const r = await issue('2026-01-20');
    expect(r.row.invoice_date).toBe('2026-01-20');
    expect((await journal('invoice', r.invoice_id)).posting_date).toBe('2026-01-20');
    expect(r.posting_date).toBe('2026-01-20');
    expect(r.shifted_from).toBeNull();
    // وctx.now في الاختبار 2026-01-15 — يعني التاريخ جه من الفاتورة نفسها.
    expect((await journal('invoice', r.invoice_id)).posting_date).not.toBe('2026-01-15');
  }, 120000);

  it('من غير تاريخ فاتورة: الافتراضي النهاردة بتوقيت القاهرة', async () => {
    const r = await issue();
    expect(r.row.invoice_date).toBe('2026-01-15');
    expect((await journal('invoice', r.invoice_id)).posting_date).toBe('2026-01-15');
  }, 120000);

  it('تاريخ مستقبلي مسموح (التحذير في الواجهة بس)', async () => {
    const r = await issue('2026-01-31');
    expect(r.row.invoice_date).toBe('2026-01-31');
    expect((await journal('invoice', r.invoice_id)).posting_date).toBe('2026-01-31');
  }, 120000);

  it('شرط إلزامي: الـbackfill ما بيحرّكش أي قيد قديم ولا بيغيّر تاريخ أي فاتورة', async () => {
    const r = await issue('2026-01-20');
    const before = await journal('invoice', r.invoice_id);
    expect(before.posting_date).toBe('2026-01-20');
    // حالة «قبل الـmigration» (عمود فاضي على فاتورة مُرحّلة) بقت مستحيلة بالتصميم — التريجر بيرفضها.
    await expect(run('UPDATE invoices SET invoice_date=NULL WHERE id=?1', r.invoice_id)).rejects.toThrow(/billing_invoice_date_conflict/);
    // الفحص الحقيقي: مفيش فاتورة تاريخها مختلف عن تاريخ قيدها، وقبل وبعد الـbackfill نفس القيود بنفس التواريخ.
    const drifted = "SELECT COUNT(*) AS n FROM invoices i WHERE i.invoice_date IS NOT COALESCE((SELECT MIN(j.posting_date) FROM journal_entries j WHERE j.source_type='invoice' AND j.source_id=i.id AND j.posting_kind='issue' AND j.status='posted'),i.period_end)";
    expect((await stmt(drifted).first<{ n: number }>())!.n).toBe(0);
    const journals = (await stmt('SELECT COUNT(*) AS n, COALESCE(SUM(length(id)),0) AS s FROM journal_entries').first<{ n: number; s: number }>())!;
    await run(BACKFILL);
    const after = await journal('invoice', r.invoice_id);
    expect(after.posting_date, 'قيد الفاتورة القديمة اتحرك — ممنوع').toBe(before.posting_date);
    expect(after.id).toBe(before.id);
    expect((await stmt(drifted).first<{ n: number }>())!.n).toBe(0);
    expect((await stmt('SELECT COUNT(*) AS n, COALESCE(SUM(length(id)),0) AS s FROM journal_entries').first<{ n: number; s: number }>())!.s).toBe(journals.s);
    expect((await stmt('SELECT invoice_date FROM invoices WHERE id=?1', r.invoice_id).first<{ invoice_date: string }>())!.invoice_date).toBe('2026-01-20');
    expect(r.row.period_end).toBe('2026-02-01'); // العمود اتملى من القيد الفعلي، مش من period_end
  }, 120000);

  it('فاتورة بتاريخ شهر سابق اتعملت في شهر لاحق: بتظهر في ميزان الشهر السابق مش شهر الإنشاء', async () => {
    // تاريخ الفاتورة 2026-01-20، والإنشاء بيحصل في 2026-03-10.
    const january = (await monthTotals('2026-01-01', '2026-01-31'))!, march = (await monthTotals('2026-03-01', '2026-03-31'))!;
    const r = await issue('2026-01-20', mar);
    const januaryAfter = (await monthTotals('2026-01-01', '2026-01-31'))!, marchAfter = (await monthTotals('2026-03-01', '2026-03-31'))!;
    expect(januaryAfter.debit - january.debit, 'الحركة لازم تنزل في شهر تاريخ الفاتورة').toBe(1000);
    expect(januaryAfter.credit - january.credit).toBe(1000);
    expect(marchAfter.debit - march.debit, 'ممنوع تنزل في شهر الإنشاء').toBe(0);
    expect(marchAfter.credit - march.credit).toBe(0);
    expect((await journal('invoice', r.invoice_id)).posting_date).toBe('2026-01-20');
  }, 120000);

  it('التحصيل والمطابقة شغالين على فاتورة تاريخها ≠ يوم إنشائها', async () => {
    const r = await issue('2026-01-20', mar);
    const paid = await record(ctx(admin, env.DB, mar), receipt(r.family, r.invoice_id, 1000));
    expect(paid.payment_id).toBeTruthy();
    expect((await stmt('SELECT status FROM invoices WHERE id=?1', r.invoice_id).first<{ status: string }>())!.status).toBe('paid');
    expect(await issues()).toEqual([]);
  }, 120000);

  it('فاتورة مُرحّلة: تعديل تاريخها مرفوض على مستوى الجدول', async () => {
    const r = await issue('2026-01-20');
    await expect(run('UPDATE invoices SET invoice_date=?2 WHERE id=?1', r.invoice_id, '2026-01-21')).rejects.toThrow(/billing_invoice_date_conflict/);
    expect((await stmt('SELECT invoice_date FROM invoices WHERE id=?1', r.invoice_id).first<{ invoice_date: string }>())!.invoice_date).toBe('2026-01-20');
  }, 120000);

  it('شهر مقفول: القيد بيتزحزح لأول فترة مفتوحة + بانر، وتاريخ الفاتورة ما بيتغيّرش', async () => {
    const { draft_id } = await draft('2026-01-20');
    expect(await close('2026-01', mar)).toMatchObject({ locked: true });
    const r = await confirmInvoiceDraft(ctx(admin, env.DB, mar), { draft_id });
    expect(r.posting_date).toBe('2026-02-01');
    expect(r.shifted_from).toBe('2026-01-20');
    expect((await journal('invoice', r.invoice_id)).posting_date).toBe('2026-02-01');
    expect((await stmt('SELECT invoice_date FROM invoices WHERE id=?1', r.invoice_id).first<{ invoice_date: string }>())!.invoice_date).toBe('2026-01-20');
    const bal = (await stmt("SELECT SUM(l.debit) AS d, SUM(l.credit) AS c FROM journal_lines l JOIN journal_entries j ON j.id=l.entry_id WHERE j.source_type='invoice' AND j.source_id=?1", r.invoice_id).first<{ d: number; c: number }>())!;
    expect(bal.d).toBe(1000);
    expect(bal.c).toBe(1000);
    await reopen('2026-01');
  }, 120000);
});
