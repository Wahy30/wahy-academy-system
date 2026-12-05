// QA 5 ديسمبر (طلب أحمد): سبب منع إصدار المسودة يتقال قبل الضغط، بنفس قاعدة الإصدار — من غير ما يمنع أي مسودة صالحة.
import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import type { Principal } from '../src/contracts/api';
import { authorize } from '../src/worker/rbac';
import { TxImpl } from '../src/worker/tx';
import { def } from '../src/modules/billing/module';
import type { Ctx } from '../src/modules/billing/service';
import { createInvoiceDraft, reviseInvoiceDraft } from '../src/modules/billing/invoice-drafts';
import { confirmInvoiceDraft, returnInvoiceToDraft } from '../src/modules/billing/invoice-lifecycle';
import { draftIssueBlock } from '../src/modules/billing/invoice-issuance';
import { setFinancialSourceActive } from '../src/modules/billing/ledger-catalog';
import { ulid } from '../src/shared/ulid';
import { createCard, resetFamilies } from './support/families-harness';

const at = '2026-01-15T12:00:00.000Z', now = new Date(at);
const admin: Principal = { kind: 'user', userId: 'u_admin', role: 'admin' }, owner: Principal = { kind: 'user', userId: 'u_owner', role: 'owner' };
const ctx = (p: Principal = admin): Ctx => ({ db: env.DB, now, auth: authorize(p, 'billing.recordPayment')!, tx: new TxImpl({ db: env.DB, module: def, actor: ('user:' + (p as { userId: string }).userId) as never, now: () => now }) });
const run = (sql: string, ...a: unknown[]) => env.DB.prepare(sql).bind(...a).run();
const one = <T>(sql: string, ...a: unknown[]) => env.DB.prepare(sql).bind(...a).first<T>();

let booted = false, seq = 0;
async function seed() {
  if (!booted) { booted = true; await resetFamilies(); }
  for (const code of ['invoice', 'journal_reversal']) {
    const s = await one<{ active: number; updated_at: string }>('SELECT active,updated_at FROM financial_source_types WHERE code=?1', code);
    if (s && s.active === 0) await setFinancialSourceActive(ctx(owner), { source_type: code, active: true, expected_updated_at: s.updated_at });
  }
  const f = (await createCard('+121355502' + (40 + (seq++)))).family.id, t = ulid(), c = ulid(), s = ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake T','male',600,?2,?2)", t, at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)", c, f, at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,'USD','2026-01-01','Africa/Cairo',?5,?5)", s, c, f, t, at);
  return { family_id: f, period_start: '2026-01-01', period_end: '2026-02-01', due_date: '2026-01-05', currency: 'USD', discount: { mode: 'amount', value: 0 }, lines: [{ subscription_id: s, currency: 'USD', amount: 1000, discount: { mode: 'amount', value: 0 } }] };
}

it('a fresh draft has no block; another invoice for the same period blocks it with its number', async () => {
  const b = await seed();
  const d = await createInvoiceDraft(ctx(), b as never);
  expect(await draftIssueBlock(env.DB, d.draft_id)).toBeNull();
  const first = await confirmInvoiceDraft(ctx(), { draft_id: d.draft_id });
  const ref = (await one<{ reference: string | null }>('SELECT reference FROM invoices WHERE id=?1', first.invoice_id))!.reference!;
  // مسودة تانية لنفس الفترة: السبب ظاهر من أول ما الصفحة تفتح، وبيذكر رقم الفاتورة اللي واقفة في الطريق.
  const second = await createInvoiceDraft(ctx(), b as never);
  const text = await draftIssueBlock(env.DB, second.draft_id);
  expect(text).toContain(ref);
  expect(text).toContain('فاتورة تانية للأسرة');
});

it('a returned draft stays issuable while its own voided invoice is the only overlap', async () => {
  const b = await seed();
  const d = await createInvoiceDraft(ctx(), b as never);
  await confirmInvoiceDraft(ctx(), { draft_id: d.draft_id });
  const ret = await returnInvoiceToDraft(ctx(), { draft_id: d.draft_id, reason_code: 'correction' });
  expect(await draftIssueBlock(env.DB, ret.draft_id!)).toBeNull();
  await confirmInvoiceDraft(ctx(), { draft_id: ret.draft_id! });
});

it('a superseded draft says it was replaced, not a vague conflict', async () => {
  const b = await seed();
  const d = await createInvoiceDraft(ctx(), b as never);
  await reviseInvoiceDraft(ctx(), { draft_id: d.draft_id, reason_code: 'correction', draft: { ...b, lines: b.lines } });
  expect(await draftIssueBlock(env.DB, d.draft_id)).toContain('اتستبدلت بتصحيح');
});
