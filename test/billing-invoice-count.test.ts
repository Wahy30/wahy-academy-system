// «1-80 / الإجمالي»: العدّ بيتحسب على نفس فلاتر القايمة (العائلة/الحالة/الرقم) وبيرجع بس لما الشاشة تطلبه.
// البيانات وهمية.
import { env } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import { ulid } from '../src/shared/ulid';
import { createCard, frt, resetFamilies } from './support/families-harness';
import { call } from './support/harness';
beforeEach(async () => { await env.DB.batch(['payment_allocations', 'invoice_lines', 'payments', 'invoices'].map(t => env.DB.prepare('DELETE FROM ' + t))); await resetFamilies(); });
const at = new Date(Date.now() - 3600000).toISOString();
const add = async (family: string, status: string, reference: string) => {
  const id = ulid();
  await env.DB.prepare("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,reference,created_at,updated_at) VALUES(?1,?2,'2026-11-01','2026-12-01','2026-11-10','USD',4800,0,4800,?3,?4,?5,?5)").bind(id, family, status, reference, at).run();
  return id;
};
it('returns the filtered total only when count=1, and it matches the filters', async () => {
  const a = (await createCard('+12125550171', { parent_name: 'Fictional One' })).family.id;
  const b = (await createCard('+12125550172', { parent_name: 'Fictional Two' })).family.id;
  await add(a, 'open', 'INV-AAAAAAA1'); await add(a, 'paid', 'INV-AAAAAAA2'); await add(b, 'open', 'INV-BBBBBBB1');
  const page = await call(frt, 'GET', '/api/billing/invoices?limit=1&count=1', { role: 'admin' });
  expect(page.status).toBe(200);
  const j = await page.json<{ rows: unknown[]; next_cursor: string | null; total?: number }>();
  expect(j.rows).toHaveLength(1); expect(j.total).toBe(3); expect(j.next_cursor).not.toBeNull();
  const filtered = await (await call(frt, 'GET', '/api/billing/invoices?limit=80&count=1&status=open', { role: 'admin' })).json<{ rows: unknown[]; total?: number }>();
  expect(filtered.rows).toHaveLength(2); expect(filtered.total).toBe(2);
  const byFamily = await (await call(frt, 'GET', '/api/billing/invoices?limit=80&count=1&family_id=' + a, { role: 'admin' })).json<{ rows: unknown[]; total?: number }>();
  expect(byFamily.total).toBe(2);
  const byRef = await (await call(frt, 'GET', '/api/billing/invoices?limit=80&count=1&reference=INV-BBBBBBB1', { role: 'admin' })).json<{ rows: unknown[]; total?: number }>();
  expect(byRef.rows).toHaveLength(1); expect(byRef.total).toBe(1);
  // من غير count الرد زي ما هو — الشاشات القديمة ما تتأثرش
  const plain = await (await call(frt, 'GET', '/api/billing/invoices?limit=80', { role: 'admin' })).json<Record<string, unknown>>();
  expect(Object.keys(plain).sort()).toEqual(['next_cursor', 'rows']);
});
