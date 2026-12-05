// فحص QA 5 ديسمبر 2026 على دور المحاسب: الـAPI بيرفض المحادثات زي الشاشة، وبوابات الصفحات على الصلاحية مش على اسم الدور.
// فلتر «مراجعة مطلوبة» (QA المحاسب 5 ديسمبر): الفلترة على السيرفر، والفواتير اللي عليها «تمت المراجعة» بتخرج منه. بيانات وهمية.
import { describe, expect, it } from 'vitest';
import { call } from './support/harness';
import { frt } from './support/families-harness';
import { env } from 'cloudflare:test';
import type { Principal } from '../src/contracts/api';
import { authorize } from '../src/worker/rbac';
import { TxImpl } from '../src/worker/tx';
import { def } from '../src/modules/billing/module';
import type { Ctx } from '../src/modules/billing/service';
import { createInvoiceDraft } from '../src/modules/billing/invoice-drafts';
import { confirmInvoiceDraft } from '../src/modules/billing/invoice-lifecycle';
import { setFinancialSourceActive } from '../src/modules/billing/ledger-catalog';
import { ulid } from '../src/shared/ulid';
import { createCard, resetFamilies } from './support/families-harness';

const at = '2026-11-15T12:00:00.000Z', now = new Date(at);
const ownerP: Principal = { kind: 'user', userId: 'u_owner', role: 'owner' };
const ctx = (p: Principal = ownerP): Ctx => ({ db: env.DB, now, auth: authorize(p, 'billing.recordPayment')!, tx: new TxImpl({ db: env.DB, module: def, actor: ('user:' + (p as { userId: string }).userId) as never, now: () => now }) });
const run = (sql: string, ...a: unknown[]) => env.DB.prepare(sql).bind(...a).run();

async function issuedInvoice() {
  await resetFamilies();
  const src = await env.DB.prepare('SELECT active,updated_at FROM financial_source_types WHERE code=?1').bind('invoice').first<{ active: number; updated_at: string }>();
  if (src && src.active === 0) await setFinancialSourceActive(ctx(), { source_type: 'invoice', active: true, expected_updated_at: src.updated_at });
  const f = (await createCard('+12025550182', { parent_name: 'Fictional Parent' })).family.id, t = ulid(), c = ulid(), s = ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake T','male',600,?2,?2)", t, at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)", c, f, at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,'USD','2026-01-01','Africa/Cairo',?5,?5)", s, c, f, t, at);
  const b = { family_id: f, period_start: '2026-01-01', period_end: '2026-02-01', due_date: '2026-01-05', currency: 'USD', discount: { mode: 'amount', value: 100 }, lines: [{ subscription_id: s, currency: 'USD', amount: 1000, discount: { mode: 'amount', value: 0 } }] };
  const d = await createInvoiceDraft(ctx(), b as never), inv = await confirmInvoiceDraft(ctx(), { draft_id: d.draft_id });
  return inv.invoice_id;
}


describe('فلتر «مراجعة مطلوبة»', () => {
  it('بيرجع الصادرة اللي من غير مراجعة بس، والفواتير المتراجعة بتخرج منه', async () => {
    const id = await issuedInvoice();
    const before = await (await call(frt, 'GET', '/api/billing/invoices?review=required&count=1', { role: 'accountant' })).json<{ rows: { id: string }[]; total: number }>();
    expect(before.rows.some((r) => r.id === id)).toBe(true);
    expect(before.total).toBeGreaterThan(0);
    expect((await call(frt, 'POST', '/api/billing/invoices/' + id + '/review', { role: 'admin', body: {} })).status).toBe(200);
    const after = await (await call(frt, 'GET', '/api/billing/invoices?review=required&count=1', { role: 'accountant' })).json<{ rows: { id: string }[] }>();
    expect(after.rows.some((r) => r.id === id)).toBe(false);
  });
  it('قيمة غير معروفة للفلتر بترجع 400 مش نتيجة غلط', async () => {
    expect((await call(frt, 'GET', '/api/billing/invoices?review=1', { role: 'accountant' })).status).toBe(400);
    expect((await call(frt, 'GET', '/api/billing/payments?review=required', { role: 'accountant' })).status).toBe(400);
  });
});
