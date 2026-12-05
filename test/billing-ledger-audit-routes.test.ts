// Master plan M25: owner-only audit view of source switches, month lock/reopen and account changes.
import { beforeAll, describe, expect, it } from 'vitest';
import { req, resetFamilies } from './support/families-harness';
import { active, invoice, late } from './support/accounting-review-2';
import { createCard } from './support/families-harness';

beforeAll(async () => { await resetFamilies(); await active('invoice', 'payment'); });
type Ev = { id: string; entity: string; action: string; source_code: string | null; account_code: string | null; actor: string; actor_name: string | null; at: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null };
describe('ledger audit view', () => {
  it.each(['admin', 'sales', 'teacher'] as const)('%s cannot read it', async (role) => { expect((await req('GET', '/billing/ledger/audit', role)).status).toBe(403); });
  it('owner sees who switched a source, who closed and reopened a month with the reason, newest first, with paging', async () => {
    const src = await req('GET', '/billing/ledger/sources', 'owner'), inv = src.json.sources.find((s: { code: string }) => s.code === 'invoice');
    expect((await req('POST', '/billing/ledger/sources/invoice', 'owner', { active: !inv.active, expected_updated_at: inv.updated_at })).status).toBe(200);
    expect((await req('POST', '/billing/ledger/periods/2026-05/lock', 'owner', { action: 'close', expected_version: 0, expected_locked: false })).status).toBe(200);
    expect((await req('POST', '/billing/ledger/periods/2026-05/lock', 'owner', { action: 'reopen', expected_version: 1, expected_locked: true, reason: 'تصحيح مصروف متأخر' })).status).toBe(200);
    const r = await req('GET', '/billing/ledger/audit?limit=50', 'owner');
    expect(r.status).toBe(200);
    const ev: Ev[] = r.json.events, at = ev.map((e) => e.at);
    expect([...at].sort().reverse()).toEqual(at);
    const toggle = ev.find((e) => e.entity === 'financial_source_types' && e.source_code === 'invoice')!;
    expect(toggle).toMatchObject({ action: 'update', actor: 'user:u_owner' });
    expect(Boolean(toggle.before!.active)).toBe(inv.active); expect(Boolean(toggle.after!.active)).toBe(!inv.active);
    expect(ev.find((e) => e.entity === 'period_lock_actions' && e.action === 'close')!.after).toMatchObject({ period: '2026-05', locked: true });
    expect(ev.find((e) => e.entity === 'period_lock_actions' && e.action === 'reopen')!.after).toMatchObject({ period: '2026-05', locked: false, reason: 'تصحيح مصروف متأخر' });
    const p1 = await req('GET', '/billing/ledger/audit?limit=1', 'owner');
    expect(p1.json.events).toHaveLength(1); expect(p1.json.next_cursor).toBeTruthy();
    const p2 = await req('GET', `/billing/ledger/audit?limit=1&after=${encodeURIComponent(p1.json.next_cursor)}`, 'owner');
    expect(p1.json.events[0].id).toBe(ev[0]!.id); expect(p2.json.events[0].id).toBe(ev[1]!.id);
    for (const bad of ['limit=0', 'limit=101', 'after=oops', 'x=1']) expect((await req('GET', '/billing/ledger/audit?' + bad, 'owner')).status, bad).toBe(400);
  });
});

// P10-تكملة (QA المرحلة 2، 5 ديسمبر): الدفعات كانت مش ظاهرة في السجل خالص، واسم المنفذ لازم يظهر على كل الحركات.
describe('ledger audit covers payments', () => {
  it('a recorded payment shows up in the change log with the actor name and its amount', async () => {
    const src = await req('GET', '/billing/ledger/sources', 'owner'), inv = src.json.sources.find((s: { code: string; active: number }) => s.code === 'invoice');
    if (!inv.active) expect((await req('POST', '/billing/ledger/sources/invoice', 'owner', { active: true, expected_updated_at: inv.updated_at })).status).toBe(200);
    const { f, id } = await invoice((await createCard('+12025550161')).family.id);
    const pay = await req('POST', '/billing/payments', 'owner', { family_id: f, amount: 1000, currency: 'USD', paid_at: late, idempotency_key: crypto.randomUUID(), txn_ref: null, allocations: [{ invoice_id: id, amount: 1000 }] });
    expect(pay.status).toBe(200);
    const r = await req('GET', '/billing/ledger/audit?limit=50', 'owner');
    expect(r.status).toBe(200);
    const ev: Ev[] = r.json.events;
    const payment = ev.find((e) => e.entity === 'payments' && e.action === 'create')!;
    expect(payment).toBeTruthy();
    expect(payment.actor).toBe('user:u_owner');
    expect(payment.actor_name).toBeTruthy();
    expect(payment.after).toMatchObject({ amount: 1000, currency: 'USD' });
  });
});
