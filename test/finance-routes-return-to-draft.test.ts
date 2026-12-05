import { REASON_TEXT } from '../src/shared/reason-text';
// Return-to-draft endpoint (queue item 1) + 0136 audit reason column/backfill. Fictional fixtures only.
import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ulid } from '../src/shared/ulid';
import { DISCOUNT_CAP_KEY, OWNER_DISCOUNT_CAP_KEY } from '../src/modules/billing/invoice-drafts';
import { createCard, resetFamilies } from './support/families-harness';
import { http, ok, expectError, run, snapshotOf, setSource, wipe, LEDGER_GUARDS, uuid } from './support/finance-routes';

const tables = ['invoice_drafts', 'invoice_draft_lines', 'invoice_draft_history', 'invoice_draft_requests', 'invoices', 'invoice_lines', 'invoice_issuances'];
const snapshot = snapshotOf(tables);
const at = new Date().toISOString();
async function cleanup() {
  await wipe([...LEDGER_GUARDS, 'billing_draft_requests_no_delete', 'billing_draft_history_no_delete', 'billing_draft_lines_no_delete', 'billing_draft_no_delete', 'billing_issuance_no_delete'],
    ['journal_lines', 'journal_entries', 'period_lock_actions', 'period_locks', 'invoice_draft_requests', 'invoice_draft_history', 'invoice_draft_lines', 'invoice_drafts', 'invoice_issuances', 'payment_allocations', 'invoice_lines', 'payments', 'invoices'],
    [env.DB.prepare('DELETE FROM settings WHERE key IN (?1,?2)').bind(DISCOUNT_CAP_KEY, OWNER_DISCOUNT_CAP_KEY)]);
  await setSource('invoice', false); await setSource('journal_reversal', false);
}
beforeEach(async () => { await cleanup(); await resetFamilies(); await setSource('invoice', true); await setSource('journal_reversal', true); });
afterEach(cleanup);

let seq = 0;
async function confirmedInvoice() {
  const f = (await createCard('+1212555018' + String(seq++ % 10))).family.id, t = ulid(), child = ulid(), sub = ulid();
  await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake Teacher','male',600,?2,?2)", t, at);
  await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)", child, f, at);
  await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,'USD','2026-01-01','Africa/Cairo',?5,?5)", sub, child, f, t, at);
  const draft = (await ok<{ draft_id: string }>(http('POST', '/billing/invoice-drafts', { role: 'admin', body: { family_id: f, period_start: '2026-01-01', period_end: '2026-02-01', due_date: '2026-01-05', currency: 'USD', discount: { mode: 'bps', value: 500 }, lines: [{ subscription_id: sub, currency: 'USD', amount: 1000, discount: { mode: 'amount', value: 100 } }], idempotency_key: uuid() } }))).draft_id;
  const r = await ok<{ invoice_id: string }>(http('POST', '/billing/invoice-drafts/' + draft + '/confirm', { role: 'owner', body: {} }));
  return { f, sub, draft, invoice_id: r.invoice_id };
}
const REASON = 'الفاتورة اتعملت بغلط في بند الاشتراك ولازم تتعدل';
const ret = (invoiceId: string, role: 'owner' | 'admin', body: unknown) => http('POST', '/billing/invoices/' + invoiceId + '/return-to-draft', { role, body });
const auditRows = async (invoiceId: string) => (await env.DB.prepare("SELECT action,reason,after_json FROM audit_log WHERE entity='invoices' AND entity_id=?1").bind(invoiceId).all<{ action: string; reason: string | null; after_json: string }>()).results;

describe('POST /billing/invoices/:id/return-to-draft', () => {
  it('owner returns a confirmed invoice: replacement draft, return_to_draft audit with readable reason, no void row', async () => {
    const { invoice_id } = await confirmedInvoice();
    const r = await ok<{ invoice_id: string; draft_id: string; replay: boolean }>(ret(invoice_id, 'owner', { reason: REASON }));
    expect(r).toMatchObject({ invoice_id, replay: false }); expect(r.draft_id).toBeTruthy();
    expect((await env.DB.prepare('SELECT status FROM invoices WHERE id=?1').bind(invoice_id).first<{ status: string }>())!.status).toBe('void');
    const audits = await auditRows(invoice_id);
    expect(audits.some(a => a.action === 'void')).toBe(false);
    const row = audits.find(a => a.action === 'return_to_draft')!;
    expect(row.reason).toBe(REASON);
    expect(JSON.parse(row.after_json)).toMatchObject({ status: 'void', reason_code: 'other', reason_text: REASON });
  });
  it('admin (financial permission) can return, sales is refused by the gate, and a missing or short reason is refused in Arabic', async () => {
    const { invoice_id } = await confirmedInvoice();
    await expectError(snapshot, () => http('POST', '/billing/invoices/' + invoice_id + '/return-to-draft', { role: 'sales', body: { reason: REASON } }), 403, 'forbidden');
    const r = await ok<{ draft_id: string; replay: boolean }>(ret(invoice_id, 'admin', { reason: REASON }));
    expect(r.replay).toBe(false);
    const second = await confirmedInvoice();
    await expectError(snapshot, () => ret(second.invoice_id, 'owner', {}), 400, 'validation');
    await expectError(snapshot, () => ret(second.invoice_id, 'owner', { reason: 'آه' }), 400, 'validation');
  });
  it('a returned (void) invoice replays its replacement draft instead of creating another (QA: message coverage)', async () => {
    const { invoice_id } = await confirmedInvoice();
    // الخيار أ: الإلغاء بقى إرجاع لمسودة (مفيش إلغاء مباشر للصادرة).
    await ok(ret(invoice_id, 'owner', { reason: REASON }));
    // الخيار أ: الفاتورة الملغاة (المرجعة) ما بتترجعش تاني — النداء التاني بيعيد نفس المسودة البديلة (replay) ومابيعملش واحدة جديدة.
    const res = await ret(invoice_id, 'owner', { reason: REASON });
    expect(res.status).toBe(200);
    expect((await res.json()) as { replay?: boolean }).toMatchObject({ replay: true });
  });
  it('two concurrent calls: one wins or replays, the loser never leaks an English conflict message', async () => {
    const { invoice_id } = await confirmedInvoice();
    const [a, b] = await Promise.all([ret(invoice_id, 'owner', { reason: REASON }), ret(invoice_id, 'owner', { reason: REASON })]);
    const bodies = await Promise.all([a, b].map(async (r) => ({ status: r.status, json: (await r.json()) as { error?: { message: string; reason?: string }; replay?: boolean } })));
    expect(bodies.some((x) => x.status === 200)).toBe(true);
    for (const x of bodies) {
      // قرار أحمد 4 Dec 2026: الرسالة = نص السبب العربي من المصدر الواحد (مش نص داخلي إنجليزي).
      if (x.status === 409) expect(x.json.error?.reason).toBe('record_changed');
      expect(JSON.stringify(x.json)).not.toMatch(/confirmed draft unavailable|record changed since you loaded it|invoice draft conflicts with existing records/);
    }
  });
  it('a never-issued draft id gets the Arabic "still a draft" message with its repair step', async () => {
    const f = (await createCard('+1212555018' + String(seq++ % 10))).family.id, t = ulid(), child = ulid(), sub = ulid();
    await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake Teacher','male',600,?2,?2)", t, at);
    await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)", child, f, at);
    await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1000,'USD','2026-01-01','Africa/Cairo',?5,?5)", sub, child, f, t, at);
    const draft = (await ok<{ draft_id: string }>(http('POST', '/billing/invoice-drafts', { role: 'admin', body: { family_id: f, period_start: '2026-01-01', period_end: '2026-02-01', due_date: '2026-01-05', currency: 'USD', discount: { mode: 'bps', value: 500 }, lines: [{ subscription_id: sub, currency: 'USD', amount: 1000, discount: { mode: 'amount', value: 100 } }], idempotency_key: uuid() } }))).draft_id;
    const res = await ret(draft, 'owner', { reason: REASON });
    expect(res.status).toBe(409);
    const msg = ((await res.json()) as { error: { message: string } }).error.message;
    // الرسالة المفصّلة بتغلب نص القاموس العام (app.ts): الموظف يشوف إنها مسودة والإصلاح إيه
    expect(msg).toBe('الفاتورة دي لسه مسودة، ما اتصدرتش أصلًا — عدّلها من شاشة الإصدار على طول، مفيش حاجة تترجّع.');
    expect(msg).not.toBe(REASON_TEXT.invalid_state);
  });
  it('an anonymized family gets the Arabic anonymized message instead of the generic unavailable one', async () => {
    const { f, invoice_id } = await confirmedInvoice();
    // mimic the real anonymization: personal fields cleared, otherwise the 0010 guard aborts later cleanup updates on the row
    await run("UPDATE families SET anonymized_at=?2,parent_name=NULL,email=NULL,state_city=NULL,notes=NULL,next_step='[REDACTED]',priority_suggested_reason=NULL,portal_auth_version=portal_auth_version+1,updated_at=?2 WHERE id=?1", f, at);
    const res = await ret(invoice_id, 'owner', { reason: REASON });
    expect(res.status).toBe(409);
    const msg = ((await res.json()) as { error: { message: string } }).error.message;
    expect(msg).toContain('مجهّلة'); expect(msg).not.toContain('unavailable');
  });
  it('second call replays the same replacement draft', async () => {
    const { invoice_id } = await confirmedInvoice();
    const first = await ok<{ draft_id: string; replay: boolean }>(ret(invoice_id, 'owner', { reason: REASON }));
    const second = await ok<{ draft_id: string; replay: boolean }>(ret(invoice_id, 'owner', { reason: REASON }));
    expect(second).toMatchObject({ draft_id: first.draft_id, replay: true });
    expect((await auditRows(invoice_id)).filter(a => a.action === 'return_to_draft')).toHaveLength(1);
  });
  it('a re-issued replacement gets its own new number while the original keeps its own', async () => {
    const { invoice_id } = await confirmedInvoice();
    const r = await ok<{ draft_id: string }>(ret(invoice_id, 'owner', { reason: REASON }));
    const reissued = await ok<{ invoice_id: string }>(http('POST', '/billing/invoice-drafts/' + r.draft_id + '/confirm', { role: 'owner', body: {} }));
    expect(reissued.invoice_id).not.toBe(invoice_id);
    const doc = await ok<{ reference?: string }>(http('GET', '/billing/invoices/' + reissued.invoice_id + '/document', { role: 'owner' }));
    expect(doc.reference).toMatch(/^INV\/\d{4}\/\d{5}$/); // تسلسلي مخزن بصيغة 0140، مش مشتق من المعرف (رِلي المنسق 8:03 م)
    const original = await ok<{ reference?: string }>(http('GET', '/billing/invoices/' + invoice_id + '/document', { role: 'owner' }));
    // قرار محاسبي 4 Dec 2026: البديلة رقم جديد، والأصل بيفضل برقمه كمرجع للنسخة الملغاة.
    expect(original.reference).toMatch(/^INV\/\d{4}\/\d{5}$/);
    expect(original.reference).not.toBe(doc.reference);
  });
  it('a recorded payment allocation blocks the return with the Arabic guard', async () => {
    const { f, invoice_id } = await confirmedInvoice();
    await ok(http('POST', '/billing/payments', { role: 'admin', body: { family_id: f, amount: 855, currency: 'USD', paid_at: '2026-01-10T12:00:00.000Z', idempotency_key: uuid(), txn_ref: null, allocations: [{ invoice_id, amount: 855 }] } }));
    const res = await ret(invoice_id, 'owner', { reason: REASON });
    expect(res.status).toBe(409);
    const body = await res.json() as { error: { message: string } };
    expect(body.error.message).toContain('اعكس الدفعة الأول');
    expect((await env.DB.prepare('SELECT status FROM invoices WHERE id=?1').bind(invoice_id).first<{ status: string }>())!.status).not.toBe('void');
  });
  it('a locked issue month blocks the return with the Arabic guard', async () => {
    const { invoice_id } = await confirmedInvoice();
    const month = (await env.DB.prepare("SELECT posting_date FROM journal_entries WHERE source_type='invoice' AND source_id=?1 AND posting_kind='issue' AND status='posted'").bind(invoice_id).first<{ posting_date: string }>())!.posting_date.slice(0, 7);
    await run("INSERT INTO period_locks(id,period,created_at,created_by) VALUES(?1,?2,?3,'user:u_owner')", ulid(), month, at);
    const res = await ret(invoice_id, 'owner', { reason: REASON });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain('اتقفل محاسبيًا');
  });
});

describe('0136 audit reason column and backfill', () => {
  it('column exists, new writes are derived by the unified extractor, and the backfill is event-aware, filtered and idempotent', async () => {
    const cols = (await env.DB.prepare("SELECT name FROM pragma_table_info('audit_log')").all<{ name: string }>()).results.map(c => c.name);
    expect(cols).toContain('reason');
    const put = (entity: string, action: string, after: unknown, before: unknown = null) => {
      const eid = ulid();
      return run("INSERT INTO audit_log(id,actor,entity,entity_id,action,before_json,after_json,at) VALUES(?1,'user:u_owner',?2,?3,?4,?5,?6,?7)", ulid(), entity, eid, action, before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after), at).then(() => eid);
    };
    const retDraft = await put('invoices', 'return_to_draft', { status: 'void', reason_code: 'other', reason_text: 'سبب حر مقروء' });
    const coded = await put('invoices', 'void', { status: 'void', reason_code: 'duplicate' });
    const stopped = await put('subscriptions', 'change_close', { status: 'stopped', stop_reason_key: 'parent_request' });
    const empty = await put('invoices', 'void', { status: 'void' });
    const cancel = await put('refund_cancellations', 'create', { reason: 'إلغاء مكرر' }, { reason: 'قبل' });
    const redacted = await put('invoices', 'void', { status: 'void', reason_text: '[REDACTED]' });
    const numeric = await put('invoices', 'void', { status: 'void', reason_code: 42 });
    const blank = await put('invoices', 'void', { status: 'void', reason_text: '   ' });
    const defer = await put('ad_spend_postings', 'defer', { reason_code: 'month_locked', backfill_reason: 'historic import' });
    const paused = await put('subscriptions', 'pause', { status: 'paused', pause_note: 'ملاحظة شخصية' });
    const unknown = await put('weird_entity', 'create', { reason: 'لا يستخرج' });
    const migration = env.TEST_MIGRATIONS.find(m => m.name.startsWith('0136'))!;
    const seq = migration.queries.filter(q => !/ALTER TABLE/i.test(q));
    expect(seq.some(q => /DROP TRIGGER IF EXISTS audit_log_no_update/i.test(q))).toBe(true);
    expect(seq.some(q => /UPDATE audit_log/i.test(q))).toBe(true);
    expect(seq.some(q => /CREATE TRIGGER audit_log_no_update/i.test(q))).toBe(true);
    for (const q of seq) await env.DB.prepare(q).run();
    const read = async (id: string) => (await env.DB.prepare('SELECT reason FROM audit_log WHERE entity_id=?1').bind(id).first<{ reason: string | null }>())!.reason;
    expect(await read(retDraft)).toBe('سبب حر مقروء');      // reason_text wins for the return event
    expect(await read(coded)).toBe('duplicate');
    expect(await read(stopped)).toBe('parent_request');
    expect(await read(empty)).toBeNull();                   // no recorded reason stays NULL
    expect(await read(cancel)).toBe('إلغاء مكرر');          // after wins over before for refund cancellations
    expect(await read(redacted)).toBeNull();                // the redaction marker is not a reason
    expect(await read(numeric)).toBeNull();                 // non-text JSON is refused, not stringified
    expect(await read(blank)).toBeNull();                   // blank text is refused
    expect(await read(defer)).toBe('month_locked');         // event reason, never backfill_reason
    expect(await read(paused)).toBeNull();                  // pause_note is personal — never copied
    expect(await read(unknown)).toBeNull();                 // unmapped event: nothing invented
    // the guard is back, byte-identical to 0007
    const g0007 = env.TEST_MIGRATIONS.find(m => m.name.startsWith('0007'))!.queries.find(q => /CREATE TRIGGER audit_log_no_update/i.test(q))!;
    const now = (await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='audit_log_no_update'").first<{ sql: string }>())!.sql;
    expect(now.replace(/\s+/g, ' ')).toBe(g0007.replace(/\s+/g, ' ').replace(/^CREATE TRIGGER/i, 'CREATE TRIGGER'));
    // idempotent: a second run does not overwrite a reason written explicitly after the first backfill
    const explicit = ulid();
    const { auditStatement } = await import('../src/worker/tx');
    await auditStatement(env.DB, { actor: 'user:u_owner', userId: null, requestId: null, at, entity: 'invoices', entityId: explicit, action: 'return_to_draft', after: { status: 'void', reason_code: 'other', reason_text: 'من المستخرج الموحد' } }).run();
    expect(await read(explicit)).toBe('من المستخرج الموحد'); // derived at write time by the unified extractor
    for (const q of seq) await env.DB.prepare(q).run();
    expect(await read(explicit)).toBe('من المستخرج الموحد');
    expect(await read(coded)).toBe('duplicate');
    // redaction closes the column gap: scrubbing the JSON recomputes the column — coded key survives, free text goes
    const { redactAudit } = await import('../src/worker/audit-redaction');
    const freeOnly = await put('invoices', 'return_to_draft', { status: 'void', reason_text: 'نص حر فقط' });
    for (const q of seq) await env.DB.prepare(q).run();
    expect(await read(freeOnly)).toBe('نص حر فقط');
    await redactAudit(env.DB, { targets: [{ entity: 'invoices', entityId: freeOnly }, { entity: 'invoices', entityId: coded }], reason: 'إخفاء اختباري', actor: 'user:u_owner', userId: null, fields: ['reason_text'] });
    expect(await read(freeOnly)).toBeNull();
    expect(await read(coded)).toBe('duplicate');
    // the unified TS extractor agrees with the SQL mapping on these fixtures
    const { auditReason } = await import('../src/worker/audit-reason');
    expect(auditReason('invoices', 'return_to_draft', null, { reason_code: 'other', reason_text: 'سبب حر مقروء' })).toBe('سبب حر مقروء');
    expect(auditReason('subscriptions', 'pause', null, { pause_note: 'ملاحظة شخصية' })).toBeNull();
    expect(auditReason('invoices', 'void', null, { reason_code: 42 })).toBeNull();
  });
});
