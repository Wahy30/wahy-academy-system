// Master plan batch 1 (M2-M4): ledger report, journal, period state, close checklist and lock routes over HTTP. Fictional data, local D1 only.
import { beforeAll, describe, expect, it } from 'vitest';
import { active, env, invoice, run } from './support/accounting-review-2';
import { createCard, req, resetFamilies } from './support/families-harness';

beforeAll(async () => { await resetFamilies(); await active('invoice', 'payment'); });
const Z = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const READS = [`/billing/ledger/reports?kind=trial_balance&currency=USD&period_end=2026-12-31&period_start=2026-01-01`, `/billing/ledger/journals/${Z}`, '/billing/ledger/periods/2026-01', '/billing/ledger/periods/2026-01/checklist'];

describe('ledger report and period routes', () => {
  it.each(['sales', 'marketing', 'coordinator', 'teacher'] as const)('%s cannot open any ledger report route', async (role) => {
    for (const p of READS) expect((await req('GET', p, role)).status, `${role} ${p}`).toBe(403);
    expect((await req('POST', '/billing/ledger/periods/2026-01/lock', role, { action: 'close', expected_version: 0, expected_locked: false })).status).toBe(403);
  });
  it('admin reads but cannot close or reopen a month', async () => {
    for (const p of READS.filter((x) => !x.includes('/journals/'))) expect((await req('GET', p, 'admin')).status, p).toBe(200);
    expect((await req('POST', '/billing/ledger/periods/2026-01/lock', 'admin', { action: 'close', expected_version: 0, expected_locked: false })).status).toBe(403);
  });
  it('المحاسب يفتح قايمة إقفال الفترة وميقفلش (قرار 5 ديسمبر: بيجهّز، المالك بيقفل)', async () => {
    await run("INSERT OR REPLACE INTO users(id,name,username,password_hash,role,role_key,active,created_at,updated_at) VALUES('u_accountant','Fake accountant','u_accountant','x','coordinator','accountant',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')");
    const cl = await req('GET', '/billing/ledger/periods/2026-01/checklist', 'accountant');
    expect(cl.status).toBe(200);
    const lock = await req('POST', '/billing/ledger/periods/2026-01/lock', 'accountant', { action: 'close', expected_version: 0, expected_locked: false });
    expect(lock.status).toBe(403);
    expect((await req('GET', '/billing/ledger/periods/2026-01/checklist', 'owner')).status).toBe(200);
  });
  it('rejects bad kind, extra query fields, bad limit and bad cursor', async () => {
    const base = 'currency=USD&period_end=2026-12-31&period_start=2026-01-01';
    expect((await req('GET', `/billing/ledger/reports?kind=nope&${base}`, 'owner')).status).toBe(400);
    expect((await req('GET', `/billing/ledger/reports?kind=trial_balance&${base}&x=1`, 'owner')).status).toBe(400);
    expect((await req('GET', `/billing/ledger/reports?kind=trial_balance&${base}&limit=abc`, 'owner')).status).toBe(400);
    expect((await req('GET', `/billing/ledger/reports?kind=balances&${base}`, 'owner')).status).toBe(400);
    expect((await req('GET', '/billing/ledger/periods/2026-01/checklist?after=notjson', 'owner')).status).toBe(400);
    expect((await req('GET', '/billing/ledger/periods/2026-13', 'owner')).status).toBe(400);
    expect((await req('GET', `/billing/ledger/journals/${Z}`, 'owner')).status).toBe(409);
  });
  it('an issued invoice shows exact amounts per currency, never mixed, and drills down to its journal', async () => {
    const q = (kind: string, cur: string) => req('GET', `/billing/ledger/reports?kind=${kind}&currency=${cur}&period_end=2099-12-31&period_start=2000-01-01`, 'admin');
    await invoice((await createCard('+12025550171')).family.id);
    const tb = await q('trial_balance', 'USD');
    expect(tb.status).toBe(200);
    expect(tb.json).toMatchObject({ kind: 'trial_balance', currency: 'USD', balanced: true, line_count: 2, total: { debit: 1000, credit: 1000 } });
    expect(tb.json.rows.map((r: { account_code: string; debit: number; credit: number }) => [r.account_code, r.debit, r.credit]).sort()).toEqual([['receivable', 1000, 0], ['tuition', 0, 1000]]);
    expect((await q('income_statement', 'USD')).json.total).toMatchObject({ revenue: 1000, expense: 0, net_income: 1000 });
    expect((await q('trial_balance', 'EGP')).json).toMatchObject({ currency: 'EGP', line_count: 0, total: { debit: 0, credit: 0 }, rows: [] });
    await invoice((await createCard('+12025550172')).family.id, 'EGP');
    expect((await q('trial_balance', 'USD')).json.total).toMatchObject({ debit: 1000, credit: 1000 });
    const egp = await q('income_statement', 'EGP');
    expect(egp.json).toMatchObject({ currency: 'EGP', total: { revenue: 1000 } });
    expect(egp.json.rows.flatMap((r: { lines: { journal_id: string }[] }) => r.lines).length).toBe(1);
    const journalId = tb.json.rows[0].journal_ids[0] as string;
    const j = await req('GET', `/billing/ledger/journals/${journalId}`, 'owner');
    expect(j.status).toBe(200); expect(j.json.journal).toMatchObject({ id: journalId, currency: 'USD' }); expect(j.json.total).toMatchObject({ debit: 1000, credit: 1000 });
  });
  it('admin cannot reopen a month the owner closed; the owner can, with a reason, and posting follows the lock', async () => {
    const lock = (role: 'owner' | 'admin', body: Record<string, unknown>) => req('POST', '/billing/ledger/periods/2026-04/lock', role, body);
    const post = () => run("INSERT INTO journal_entries(id,source_type,source_id,posting_kind,posting_date,currency,status,created_at,created_by,updated_at) VALUES(?1,'invoice',?2,'issue','2026-04-10','USD','draft','2026-04-10T10:00:00.000Z','user:u_admin','2026-04-10T10:00:00.000Z')", crypto.randomUUID().replace(/-/g, '').slice(0, 26).toUpperCase(), crypto.randomUUID().replace(/-/g, '').slice(0, 26).toUpperCase());
    expect((await lock('owner', { action: 'close', expected_version: 0, expected_locked: false })).status).toBe(200);
    await expect(post()).rejects.toThrow(/period|locked|conflict/i);
    const reopenBody = { action: 'reopen', expected_version: 1, expected_locked: true, reason: 'تصحيح مصروف متأخر' };
    expect((await lock('admin', reopenBody)).status).toBe(403);
    expect((await req('GET', '/billing/ledger/periods/2026-04', 'owner')).json).toEqual({ period: '2026-04', version: 1, locked: true });
    expect((await lock('owner', reopenBody)).status).toBe(200);
    expect((await req('GET', '/billing/ledger/periods/2026-04', 'owner')).json).toEqual({ period: '2026-04', version: 2, locked: false });
  });
  it('owner closes, reopen needs a reason that lands in the audit record, stale versions are refused', async () => {
    const lock = (body: Record<string, unknown>, role: 'owner' | 'admin' = 'owner') => req('POST', '/billing/ledger/periods/2026-02/lock', role, body);
    const s0 = await req('GET', '/billing/ledger/periods/2026-02', 'owner');
    expect(s0.json).toEqual({ period: '2026-02', version: 0, locked: false });
    const closed = await lock({ action: 'close', expected_version: 0, expected_locked: false });
    expect(closed.status).toBe(200); expect(closed.json).toMatchObject({ locked: true, version: 1 });
    expect((await lock({ action: 'close', expected_version: 0, expected_locked: false })).status).toBe(409);
    expect((await lock({ action: 'reopen', expected_version: 1, expected_locked: true })).status).toBe(400);
    expect((await lock({ action: 'reopen', expected_version: 1, expected_locked: true, reason: 'x' })).status).toBe(400);
    expect((await lock({ action: 'close', expected_version: 1, expected_locked: true, reason: 'not allowed on close' })).status).toBe(400);
    const reopened = await lock({ action: 'reopen', expected_version: 1, expected_locked: true, reason: 'تصحيح مصروف متأخر' });
    expect(reopened.status).toBe(200); expect(reopened.json).toMatchObject({ locked: false, version: 2 });
    const audit = await env.DB.prepare("SELECT after_json FROM audit_log WHERE entity='period_lock_actions' AND action='reopen' ORDER BY at DESC LIMIT 1").first<{ after_json: string }>();
    expect(JSON.parse(audit!.after_json)).toMatchObject({ period: '2026-02', version: 2, locked: false, reason: 'تصحيح مصروف متأخر' });
    const cl = await req('GET', '/billing/ledger/periods/2026-02/checklist', 'owner');
    expect(cl.status).toBe(200); expect(cl.json).toMatchObject({ period: '2026-02', scope: 'global', locked: false, can_reopen: false });
  });
  it('exchange rates: owner and accountant read, only the owner writes, newest date first, bad input refused', async () => {
    const post = (role: 'owner' | 'admin' | 'sales' | 'accountant', b: Record<string, unknown>) => req('POST', '/billing/exchange-rates', role, b);
    const mk = (day: string, rate: number) => ({ from_currency: 'USD', to_currency: 'EGP', effective_date: day, rate_scaled: rate, confirm_large_change: false, source: 'manual_cbe', reference: 'نشرة البنك المركزي', idempotency_key: crypto.randomUUID() });
    expect((await post('admin', mk('2026-11-01', 50_000_000))).status).toBe(403);
    expect((await post('sales', mk('2026-11-01', 50_000_000))).status).toBe(403);
    expect((await post('owner', mk('2026-11-01', 50_000_000))).status).toBe(200);
    expect((await post('owner', mk('2026-12-01', 51_250_000))).status).toBe(200);
    expect((await post('owner', { ...mk('2026-12-01', 0) })).status).toBe(400);
    expect((await post('owner', { ...mk('2026-12-01', 1), extra: 1 })).status).toBe(400);
    const noProv = mk('2026-12-02', 50_500_000) as Record<string, unknown>; delete noProv.source;
    expect((await post('owner', noProv)).status).toBe(400);
    expect((await post('owner', { ...mk('2026-12-02', 50_500_000), source: 'auto', reference: 'x' })).status).toBe(400);
    expect((await post('owner', { ...mk('2026-12-02', 50_500_000), reference: 'ab' })).status).toBe(400);
    const list = await req('GET', '/billing/exchange-rates?from_currency=USD&to_currency=EGP', 'owner');
    expect(list.status).toBe(200);
    expect(list.json.rates.map((r: { effective_date: string }) => r.effective_date)).toEqual(['2026-12-01', '2026-11-01']);
    expect((await req('GET', '/billing/exchange-rates?from_currency=USD&to_currency=USD', 'owner')).status).toBe(400);
    expect((await req('GET', '/billing/exchange-rates?from_currency=USD', 'owner')).status).toBe(400);
    expect((await req('GET', '/billing/exchange-rates?from_currency=USD&to_currency=EGP', 'teacher')).status).toBe(403);
    // قرار 5 ديسمبر: الإدارة من باقي الأدوار — الشاشة مخفية والقراءة 403 على السيرفر.
    expect((await req('GET', '/billing/exchange-rates?from_currency=USD&to_currency=EGP', 'admin')).status).toBe(403);
    // قرار 5 ديسمبر 2026 (تصويت 4-0): المحاسب يقرأ أسعار الصرف وتعديل السعر يفضل للمالك بس.
    expect((await req('GET', '/billing/exchange-rates?from_currency=USD&to_currency=EGP', 'accountant')).status).toBe(200);
    expect((await post('accountant', mk('2026-12-03', 50_000_000))).status).toBe(403);
    expect((await req('GET', '/billing/exchange-rates?from_currency=USD&to_currency=EGP', 'coordinator')).status).toBe(403);
  });
});
