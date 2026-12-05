import { expectTechnicalDetailHidden } from './support/reason-body';
// Finance routes pilot — INV-01..06 over real HTTP. Fictional fixtures only; owner unconfirmed.
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ulid } from '../src/shared/ulid';
import { DISCOUNT_CAP_KEY, OWNER_DISCOUNT_CAP_KEY } from '../src/modules/billing/invoice-drafts';
import { createCard, resetFamilies } from './support/families-harness';
import { ROLES, http, ok, expectError, run, snapshotOf, businessOf, setSource, closeMonth, wipe, LEDGER_GUARDS, uuid } from './support/finance-routes';
import { cairoToday } from '../src/shared/time';

const tables = ['invoice_drafts', 'invoice_draft_lines', 'invoice_draft_history', 'invoice_draft_requests', 'invoices', 'invoice_lines', 'invoice_issuances'];
const snapshot = snapshotOf(tables), business = businessOf(tables);
const at = new Date().toISOString();
const SIB_OFF = { mode: 'off', bps: 0, fixed: { USD: 0, EGP: 0 }, scope: 'additional' };
async function cleanup() {
  await wipe([...LEDGER_GUARDS, 'billing_draft_requests_no_delete', 'billing_draft_history_no_delete', 'billing_draft_lines_no_delete', 'billing_draft_no_delete', 'billing_issuance_no_delete'],
    ['journal_lines', 'journal_entries', 'period_lock_actions', 'period_locks', 'invoice_draft_requests', 'invoice_draft_history', 'invoice_draft_lines', 'invoice_drafts', 'invoice_issuances', 'payment_allocations', 'invoice_lines', 'payments', 'invoices'],
    [env.DB.prepare('DELETE FROM settings WHERE key IN (?1,?2)').bind(DISCOUNT_CAP_KEY, OWNER_DISCOUNT_CAP_KEY)]);
  await setSource('invoice', false);
}
beforeEach(async () => { await cleanup(); await resetFamilies(); await setSource('invoice', true); });
afterEach(cleanup);
async function fixture(currency: 'USD' | 'EGP' = 'USD') {
  const f = (await createCard('+12125550180')).family.id, t = ulid(), child = ulid(), sub = ulid(), sub2 = ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake Teacher','male',600,?2,?2)", t, at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)", child, f, at);
  for (const s of [sub, sub2]) await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,?5,'2026-01-01','Africa/Cairo',?6,?6)", s, child, f, t, currency, at);
  const draft = (over: Record<string, unknown> = {}) => ({ family_id: f, period_start: '2026-01-01', period_end: '2026-02-01', due_date: '2026-01-05', currency, discount: { mode: 'bps', value: 500 }, lines: [{ subscription_id: sub, currency, amount: 1001, discount: { mode: 'amount', value: 100 } }], ...over });
  return { f, sub, sub2, draft };
}
const create = (body: unknown, role: 'owner' | 'admin' = 'admin') => http('POST', '/billing/invoice-drafts', { role, body });
const createOk = async (body: Record<string, unknown>, role: 'owner' | 'admin' = 'admin') => (await ok<{ draft_id: string }>(create({ ...body, idempotency_key: uuid() }, role))).draft_id;
const p = (id: string, action = '') => '/billing/invoice-drafts/' + id + (action ? '/' + action : '');

describe('INV role matrix and gates (AC-G01/G02)', () => {
  it.each(ROLES)('%s on all six routes', async (role) => {
    const { draft } = await fixture(), id = await createOk(draft()), allowed = role === 'owner' || role === 'admin';
    const calls: [string, string, unknown][] = [['GET', '/billing/invoice-discount-policy', undefined], ['POST', '/billing/invoice-drafts', { ...draft(), idempotency_key: uuid() }], ['GET', p(id), undefined],
      ['POST', p(id, 'revise'), { reason_code: 'correction', draft: draft({ due_date: '2026-01-06' }) }], ['POST', p(id, 'cancel'), { reason_code: 'duplicate' }], ['POST', p(id, 'confirm'), {}]];
    for (const [method, path, body] of calls.slice(0, allowed ? 3 : 6)) {
      if (allowed) await ok(http(method, path, { role, body }));
      else await expectError(snapshot, () => http(method, path, { role, body }), 403, 'forbidden');
    }
  });
  it('sales holds billing.recordPayment but is rejected by the gate before any financial read; anonymous 401; service token 403', async () => {
    const { draft } = await fixture(), id = await createOk(draft());
    await expectError(snapshot, () => http('GET', p(id), { role: 'sales' }), 403, 'forbidden', 'ledger administration required');
    await expectError(snapshot, () => http('GET', p(id), {}), 401, 'unauthorized');
    await expectError(snapshot, () => http('GET', p(id), { token: 'billing.recordPayment,billing.read' }), 403, 'forbidden');
    await expectError(snapshot, () => http('POST', '/billing/invoice-drafts', { token: 'billing.recordPayment', body: { ...draft(), idempotency_key: uuid() } }), 403, 'forbidden');
  });
  it('inactive or deleted admin user row, or a stale role, is denied', async () => {
    const { draft } = await fixture(), id = await createOk(draft());
    await run('UPDATE users SET active=0 WHERE id=?1', 'u_admin');
    await expectError(snapshot, () => http('GET', p(id), { role: 'admin' }), 403, 'forbidden', 'ledger actor unavailable');
    await run("UPDATE users SET active=1,role='sales' WHERE id=?1", 'u_admin');
    await expectError(snapshot, () => http('GET', p(id), { role: 'admin' }), 403, 'forbidden', 'ledger actor unavailable');
  });
});

describe('INV-01 policy', () => {
  it('returns the actor cap without side effects; invalid setting = 409', async () => {
    expect(await ok(http('GET', '/billing/invoice-discount-policy', { role: 'admin' }))).toEqual({ actor_role: 'admin', cap_bps: 2000, standard_cap_bps: 2000, sibling: SIB_OFF });
    expect(await ok(http('GET', '/billing/invoice-discount-policy', { role: 'owner' }))).toEqual({ actor_role: 'owner', cap_bps: 10000, standard_cap_bps: 2000, sibling: SIB_OFF });
    await expectError(snapshot, () => http('GET', '/billing/invoice-discount-policy?x=1', { role: 'owner' }), 400, 'validation');
    await run('INSERT INTO settings(id,key,value_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)', ulid(), DISCOUNT_CAP_KEY, '"x"', at);
    await expectError(snapshot, () => http('GET', '/billing/invoice-discount-policy', { role: 'admin' }), 409, 'conflict');
  });
});

describe('INV-02/03 create + read', () => {
  it('creates an immutable draft only (no invoice/journal) and returns the allowlisted DraftView', async () => {
    const { f, sub, draft } = await fixture(), id = await createOk(draft());
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM invoices').first('n')).toBe(0);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM journal_entries').first('n')).toBe(0);
    const v = await ok<Record<string, unknown>>(http('GET', p(id), { role: 'owner' }));
    expect(v).toEqual({ id, status: 'draft', version: 1, invoice_id: null, standard_cap_bps: 2000, owner_override: 0, reference: null, origin_invoice_id: null, family_id: f, period_start: '2026-01-01', period_end: '2026-02-01', due_date: '2026-01-05', currency: 'USD',
      subtotal: 1001, discount_mode: 'bps', discount_value: 500, invoice_discount: 45, discount_total: 145, total: 856, cap_bps: 2000,
      lines: [{ subscription_id: sub, currency: 'USD', amount: 1001, discount_mode: 'amount', discount_value: 100, line_discount: 100, invoice_discount: 45 }] });
  });
  it('durable idempotency: same key+facts+actor replays; changed facts or actor = 409; invalid key = 400; concurrent = one draft', async () => {
    const { draft } = await fixture(), key = uuid(), body = { ...draft(), idempotency_key: key };
    const a = await ok<{ draft_id: string }>(create(body)), stable = await business();
    expect(await ok(create({ ...body, idempotency_key: key.toUpperCase() }))).toEqual(a);
    expect(await business()).toEqual(stable);
    await expectError(snapshot, () => create({ ...body, due_date: '2026-01-06' }), 409, 'conflict', 'invoice draft replay differs');
    await expectError(snapshot, () => create({ ...body, currency: 'EGP', lines: [{ ...draft().lines[0], currency: 'EGP' }] }), 409, 'conflict');
    await expectError(snapshot, () => create(body, 'owner'), 409, 'conflict', 'invoice draft replay differs');
    for (const bad of [undefined, 'x', '00000000-0000-1000-8000-000000000000']) await expectError(snapshot, () => create({ ...draft(), idempotency_key: bad }), 400, 'validation');
    await expectError(snapshot, () => create(draft()), 400, 'validation');
    const twin = { ...draft({ due_date: '2026-01-07' }), idempotency_key: uuid() }, rs = await Promise.all([create(twin), create(twin)]);
    const ids = await Promise.all(rs.map((r) => r.json<{ draft_id: string }>()));
    expect(rs.map((r) => r.status)).toEqual([200, 200]);expect(ids[0]).toEqual(ids[1]);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM invoice_draft_requests').first('n')).toBe(2);
    const raw = await env.DB.prepare('SELECT key_hash FROM invoice_draft_requests').all<{ key_hash: string }>();
    expect(raw.results.every((r) => r.key_hash !== key && !r.key_hash.includes(key))).toBe(true);
  });
  it('money validation rejects without writes: zero/negative/float/-0/overflow/mixed currency/unknown currency/100% discount/unknown field/bad dates', async () => {
    const { draft, sub } = await fixture(), line = draft().lines[0]!;
    const bad = [draft({ lines: [{ ...line, amount: 0 }] }), draft({ lines: [{ ...line, amount: -5 }] }), draft({ lines: [{ ...line, amount: 10.5 }] }), draft({ lines: [{ ...line, amount: Number.MAX_SAFE_INTEGER + 2 }] }),
      draft({ lines: [{ ...line, currency: 'EGP' }] }), draft({ currency: 'EUR', lines: [{ ...line, currency: 'EUR' }] }), draft({ discount: { mode: 'bps', value: 10000 } }), draft({ extra: 1 }),
      draft({ period_end: '2026-01-01' }), draft({ due_date: undefined }), draft({ lines: [line, { ...line }] }), draft({ lines: [{ ...line, subscription_id: sub, discount: { mode: 'bps', value: 10001 } }] })];
    for (const b of bad) await expectError(snapshot, () => create({ ...b, idempotency_key: uuid() }), 400, 'validation');
  });
  it('read: invalid id 400, missing 404, merged/non-live family 404 (no existence leak)', async () => {
    const { f, draft } = await fixture(), id = await createOk(draft());
    await expectError(snapshot, () => http('GET', p('not-an-id'), { role: 'admin' }), 400, 'validation');
    await expectError(snapshot, () => http('GET', p(ulid()), { role: 'admin' }), 404, 'not_found', 'draft unavailable');
    await run('UPDATE families SET deleted_at=?2 WHERE id=?1', f, at);
    await expectError(snapshot, () => http('GET', p(id), { role: 'admin' }), 404, 'not_found', 'draft unavailable');
  });
});

describe('INV-04/05 revise + cancel', () => {
  it('revise creates a new immutable draft; stale = 409; path/body mismatch = 400; family/currency/period fixed', async () => {
    const { draft, f } = await fixture(), id = await createOk(draft());
    await expectError(snapshot, () => http('POST', p(id, 'revise'), { role: 'admin', body: { draft_id: ulid(), reason_code: 'correction', draft: draft() } }), 400, 'validation', 'path and body id differ');
    await expectError(snapshot, () => http('POST', p(id, 'revise'), { role: 'admin', body: { reason_code: 'nope', draft: draft() } }), 400, 'validation');
    await expectError(snapshot, () => http('POST', p(id, 'revise'), { role: 'admin', body: { reason_code: 'correction', draft: draft({ period_end: '2026-02-02' }) } }), 400, 'validation');
    const r = await ok<{ draft_id: string }>(http('POST', p(id, 'revise'), { role: 'admin', body: { draft_id: id, reason_code: 'correction', draft: draft({ due_date: '2026-01-09' }) } }));
    expect(r.draft_id).not.toBe(id);
    expect((await ok<{ status: string }>(http('GET', p(id), { role: 'admin' }))).status).toBe('superseded');
    // ChatGPT 22 DRAFT-M05: المسودة القديمة (superseded) ممنوع إصدارها — التأكيد بيرفض.
    await expectError(snapshot, () => http('POST', p(id, 'confirm'), { role: 'admin', body: {} }), 409, 'conflict');
    expect(await ok(http('GET', p(r.draft_id), { role: 'admin' }))).toMatchObject({ status: 'draft', due_date: '2026-01-09', family_id: f });
    await expectError(snapshot, () => http('POST', p(id, 'revise'), { role: 'admin', body: { reason_code: 'correction', draft: draft() } }), 409, 'conflict');
    await expectError(snapshot, () => http('POST', p(ulid(), 'revise'), { role: 'admin', body: { reason_code: 'correction', draft: draft() } }), 404, 'not_found');
  });
  it('cancel requires a reason, returns the same id, terminal = 409, no journal', async () => {
    const { draft } = await fixture(), id = await createOk(draft());
    await expectError(snapshot, () => http('POST', p(id, 'cancel'), { role: 'admin', body: {} }), 400, 'validation');
    expect(await ok(http('POST', p(id, 'cancel'), { role: 'admin', body: { reason_code: 'duplicate' } }))).toEqual({ draft_id: id });
    await expectError(snapshot, () => http('POST', p(id, 'cancel'), { role: 'admin', body: { reason_code: 'duplicate' } }), 409, 'conflict');
    await expectError(snapshot, () => http('POST', p(id, 'confirm'), { role: 'admin', body: {} }), 409, 'conflict');
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM journal_entries').first('n')).toBe(0);
  });
});

describe('INV-06 confirm', () => {
  it('issues invoice + journal + history atomically and replays the same invoice_id', async () => {
    const { draft } = await fixture(), id = await createOk(draft());
    const r = await ok<{ invoice_id: string }>(http('POST', p(id, 'confirm'), { role: 'admin', body: {} }));
    expect(Object.keys(r)).toEqual(['invoice_id','posting_date','shifted_from']); // عقد 0161: الواجهة محتاجة تاريخ القيد والزحزحة للبانر
    const stable = await business();
    expect(await ok(http('POST', p(id, 'confirm'), { role: 'owner', body: { draft_id: id } }))).toEqual(r);
    expect(await business()).toEqual(stable);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE source_type='invoice' AND source_id=?1").bind(r.invoice_id).first('n')).toBe(1);
    expect(await ok(http('GET', p(id), { role: 'admin' }))).toMatchObject({ status: 'confirmed', invoice_id: r.invoice_id });
    await expectError(snapshot, () => http('POST', p(id, 'confirm'), { role: 'admin', body: { draft_id: ulid() } }), 400, 'validation');
  });
  it('cap lowered after create: confirm = 400 cap exceeded with no partial writes', async () => {
    const { draft } = await fixture(), id = await createOk(draft());
    await run('INSERT INTO settings(id,key,value_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)', ulid(), DISCOUNT_CAP_KEY, '1000', at);
    await expectError(snapshot, () => http('POST', p(id, 'confirm'), { role: 'admin', body: {} }), 400, 'validation', 'invoice discount cap exceeded');
  });
  it('owner-override draft: admin can never confirm (even after the standard cap is raised); owner can', async () => {
    const { draft } = await fixture(), id = await createOk(draft({ discount: { mode: 'bps', value: 3000 } }), 'owner');
    expect(await ok(http('GET', p(id), { role: 'owner' }))).toMatchObject({ owner_override: 1 });
    await expectError(snapshot, () => http('POST', p(id, 'confirm'), { role: 'admin', body: {} }), 400, 'validation', 'invoice discount cap exceeded');
    await run('INSERT INTO settings(id,key,value_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)', ulid(), DISCOUNT_CAP_KEY, '9000', at);
    await expectError(snapshot, () => http('POST', p(id, 'confirm'), { role: 'admin', body: {} }), 403, 'forbidden', 'owner override confirmation required');
    await run("DELETE FROM settings WHERE key=?1", DISCOUNT_CAP_KEY);
    await ok(http('POST', p(id, 'confirm'), { role: 'owner', body: {} }));
  });
  it('closed posting period (server Cairo today) = 409 with no invoice/journal/history; disabled source = 409', async () => {
    const { draft } = await fixture(), id = await createOk(draft());
    await closeMonth(cairoToday(new Date()).slice(0, 7));
    // قرار 5 ديسمبر: الشهر المقفول مش بيرفض الفاتورة — القيد بيتزحزح. الرفض بيحصل بس لما مفيش شهر مفتوح جاهز،
    // والرسالة بقت تفصيلية (بتسمّي الشهر المقفول وتاريخ أول فترة مفتوحة)، فمش بنقارنها بنص القاموس العام.
    const closedBefore = await snapshot();
    const closedRes = await http('POST', p(id, 'confirm'), { role: 'admin', body: {} });
    const closedText = await closedRes.text();
    expect(closedRes.status).toBe(409);
    expect(closedText).toContain('مقفول');
    expect(await snapshot()).toEqual(closedBefore);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM invoices').first('n')).toBe(0);
    const id2 = await createOk(draft({ due_date: '2026-01-08' }));
    await setSource('invoice', false);
    await expectError(snapshot, () => http('POST', p(id2, 'confirm'), { role: 'admin', body: {} }), 409, 'conflict');
  });
  it('concurrent confirmations produce exactly one invoice', async () => {
    const { draft } = await fixture(), id = await createOk(draft());
    const rs = await Promise.all([1, 2].map(() => http('POST', p(id, 'confirm'), { role: 'admin', body: {} })));
    const ok200 = rs.filter((r) => r.status === 200);
    expect(ok200.length).toBeGreaterThanOrEqual(1);
    expect(rs.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM invoices').first('n')).toBe(1);
  });
});

describe('FIN-37: draft rejections name the real cause per line', () => {
  const zero = { mode: 'amount', value: 0 };
  async function extra(f: string, over: { currency: 'USD' | 'EGP'; end?: string | null; status?: 'active' | 'stopped' }) {
    const id = ulid(), child = ulid(), t = ulid();
    await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake Teacher','male',600,?2,?2)", t, at);
    await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)", child, f, at);
    const stopped = over.status === 'stopped';
    await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,end_date,status,stop_reason_key,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,?5,'2026-01-01',?6,?7,?8,'Africa/Cairo',?9,?9)", id, child, f, t, over.currency, over.end ?? null, stopped ? 'stopped' : 'active', stopped ? 'schedule_not_suitable' : null, at);
    return id;
  }
  const body = (f: string, currency: string, sub: string) => ({ family_id: f, period_start: '2026-02-01', period_end: '2026-03-01', due_date: '2026-02-05', currency, discount: zero, lines: [{ subscription_id: sub, currency, amount: 1000, discount: zero }], idempotency_key: uuid() });
  it('a subscription that ended before the period is named, not the generic conflict', async () => {
    const { f } = await fixture('EGP'), sub = await extra(f, { currency: 'EGP', end: '2026-01-01', status: 'stopped' });
    const j = await expectError(snapshot, () => create(body(f, 'EGP', sub)), 409, 'conflict');
    expectTechnicalDetailHidden(j, 'subscription ended before the invoice period'); // التفصيل ده بيتسجل في السجل، والشاشة بتاخد نص السبب العربي
  });
  it('a same-day stopped subscription is named', async () => {
    const { f } = await fixture('EGP'), sub = await extra(f, { currency: 'EGP', end: '2026-01-01', status: 'stopped' });
    const j = await expectError(snapshot, () => create({ ...body(f, 'EGP', sub), period_start: '2026-01-01', period_end: '2026-02-01' }), 409, 'conflict');
    expectTechnicalDetailHidden(j, 'subscription ended before the invoice period'); // التفصيل ده بيتسجل في السجل، والشاشة بتاخد نص السبب العربي
  });
  it('an active EGP subscription in a USD draft names the currency mismatch', async () => {
    const { f } = await fixture('USD'), sub = await extra(f, { currency: 'EGP' });
    const j = await expectError(snapshot, () => create(body(f, 'USD', sub)), 409, 'conflict');
    expectTechnicalDetailHidden(j, 'subscription currency differs from the draft currency'); // التفصيل ده بيتسجل في السجل، والشاشة بتاخد نص السبب العربي
  });
  it('a subscription of another family is named', async () => {
    const { f } = await fixture('USD'), other = (await createCard('+12125550181')).family.id, sub = await extra(other, { currency: 'USD' });
    const j = await expectError(snapshot, () => create(body(f, 'USD', sub)), 409, 'conflict');
    expectTechnicalDetailHidden(j, 'subscription does not belong to this family'); // التفصيل ده بيتسجل في السجل، والشاشة بتاخد نص السبب العربي
  });
  it('a valid active subscription still creates a draft', async () => {
    const { f, sub } = await fixture('USD');
    await ok(create(body(f, 'USD', sub)));
  });
});

// قرار 5 ديسمبر: «منها N فواتير لفترات مستقبلية» — العدّ من السيرفر على نفس الفلاتر، مش من الصفحة المحمّلة.
describe('INV list: future period line', () => {
  it('counts only invoices whose period month is after the posting month, per currency', async () => {
    const { draft } = await fixture();
    const now = await createOk(draft());
    await ok(http('POST', p(now, 'confirm'), { role: 'admin', body: {} }));
    const fut = await createOk(draft({ period_start: '2027-01-01', period_end: '2027-02-01', due_date: '2027-01-05' }));
    await ok(http('POST', p(fut, 'confirm'), { role: 'admin', body: {} }));
    const list = await ok<{ future_total?: { currency: string; count: number; total: number }[] }>(http('GET', '/billing/invoices?count=1&limit=80', { role: 'admin' }));
    expect(list.future_total).toHaveLength(1);
    expect(list.future_total![0]).toMatchObject({ currency: 'USD', count: 1 });
    expect(list.future_total![0]!.total).toBeGreaterThan(0);
  });
  it('says nothing when every invoice is in the posting month', async () => {
    const { draft } = await fixture();
    const id = await createOk(draft());
    await ok(http('POST', p(id, 'confirm'), { role: 'admin', body: {} }));
    const list = await ok<{ future_total?: unknown[] }>(http('GET', '/billing/invoices?count=1&limit=80', { role: 'admin' }));
    expect(list.future_total).toEqual([]);
  });
});
