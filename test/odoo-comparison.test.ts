// Odoo comparison harness — LOCAL RUN ONLY, do NOT commit (oracle files live in /downloads, not in git).
// Read-only against any real system: replays the Odoo reference week into the in-memory test D1 only.
// No staging, no production, no Odoo access. Built to tell the truth: every difference is reported
// with value and direction, not hidden behind a pass.
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { Principal } from '../src/contracts/api';
import { authorize } from '../src/worker/rbac';
import { TxImpl } from '../src/worker/tx';
import { buildRuntime } from '../src/worker/registry';
import { dispatchEvent } from '../src/worker/outbox';
import { def, module } from '../src/modules/billing/module';
import { module as chatterModule } from '../src/modules/chatter/module';
import { issueInvoice } from '../src/modules/billing/invoice-issuance';
import { record, type Ctx } from '../src/modules/billing/service';
import { createCreditNote, confirmCreditNote } from '../src/modules/billing/credit-notes';
import { createInvoiceDraft } from '../src/modules/billing/invoice-drafts';
import { confirmInvoiceDraft } from '../src/modules/billing/invoice-lifecycle';
import { setFinancialSourceActive } from '../src/modules/billing/ledger-catalog';
import { createCard, resetFamilies } from './support/families-harness';
import { ulid } from '../src/shared/ulid';


type App = { amount: number; date: string; kind: string; counterpart: string | null; counterpart_journal: string | null };
type Doc = { name: string; type: 'out_invoice' | 'out_refund'; partner: string; total_piastres: number; residual_piastres: number; invoice_date: string; due: string | null; payment_state: string; reverses: string | null; applications_in_week: App[]; applied_in_week_piastres: number; case: string };

// External oracle data, NOT part of the repo: missing file = skip, never a failure (rule: رِلي المنسق 7:32 م).
const ORACLE = (env as never as { ODOO_SAMPLE?: string; ODOO_EXPECTED?: string });
const HAS_ORACLE = !!ORACLE.ODOO_SAMPLE && !!ORACLE.ODOO_EXPECTED;
const DAYS = ['2025-02-09', '2025-02-10', '2025-02-11', '2025-02-12', '2025-02-13', '2025-02-14', '2025-02-15'];
const JOURNALS = ['خزينة الصيدلية', 'خزينة الكونتر', 'الخزينة الرئيسية', 'خزينة عيادة الأسنان', 'بنك مصر'];

const rt = buildRuntime([module,chatterModule]);
const owner: Principal = { kind: 'user', userId: 'u_owner', role: 'owner' };
const admin: Principal = { kind: 'user', userId: 'u_admin', role: 'admin' };
function ctxAt(instant: string, p: Principal): Ctx {
  const now = new Date(instant);
  return { db: env.DB, now, auth: authorize(p, 'billing.recordPayment')!, tx: new TxImpl({ db: env.DB, module: def, actor: `user:${(p as any).userId}`, now: () => now }) };
}
const run = (sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args).run();
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00.000Z') + n * 86400_000).toISOString().slice(0, 10);

describe('odoo comparison week 2025-02-09..15 (Z2024, EGP)', () => {
  const runOrSkip = HAS_ORACLE ? it : it.skip;
  runOrSkip('replays the week through our posting logic and reports every difference', async () => { // timeout يتظبط من vitest.odoo.config.ts (900 ثانية)
    const docs = JSON.parse(ORACLE.ODOO_SAMPLE!) as Doc[];
    const exp = JSON.parse(ORACLE.ODOO_EXPECTED!) as any;
    const invoices = docs.filter(d => d.type === 'out_invoice');
    const creditNotes = docs.filter(d => d.type === 'out_refund');
    // ---- Recorded gaps: assert the data still matches them, so "not covered" is verified, not assumed.
    expect(invoices.every(d => d.residual_piastres === 0)).toBe(true); // gap 1+2: no unpaid / partly paid final states in the file
    expect(invoices.filter(d => d.applied_in_week_piastres < d.total_piastres)).toHaveLength(273); // gap 5: settled after 2025-02-15, payments not in file
    expect(creditNotes.filter(d => d.case === 'credit_note_standalone')).toHaveLength(69); // gap 3: no cash-refund proof on standalone notes
    expect(creditNotes.filter(d => d.case === 'credit_note_reversing_invoice')).toHaveLength(35); // gap 4: targets partly outside the week

    // ---- Oracle sanity: the sample file recomputes to the expected totals exactly.
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    expect(invoices.length).toBe(exp.invoices.count);
    expect(sum(invoices.map(d => d.total_piastres))).toBe(exp.invoices.total);
    expect(creditNotes.length).toBe(exp.credit_notes.count);
    expect(sum(creditNotes.map(d => d.total_piastres))).toBe(exp.credit_notes.total);
    const cashApps = invoices.flatMap(d => d.applications_in_week.filter(a => a.kind === 'cash_receipt').map(a => ({ doc: d, a })));
    const cnApps = invoices.flatMap(d => d.applications_in_week.filter(a => a.kind === 'credit_note').map(a => ({ doc: d, a })));
    expect(sum(cashApps.map(x => x.a.amount))).toBe(exp.cash_receipts_applied_to_week_invoices);
    expect(sum(cnApps.map(x => x.a.amount))).toBe(exp.credit_note_applied_to_week_invoices);

    // ---- Setup: sources on, one teacher, one family + subscription per partner alias, 5 cash accounts.
    const t0 = '2025-02-01T00:00:00.000Z';
    await resetFamilies(); // once: seeds the staff users; never again (FK guard)
    for (const t of ['invoice', 'payment', 'credit_note']) {
      const s = await env.DB.prepare('SELECT updated_at FROM financial_source_types WHERE code=?1').bind(t).first<{ updated_at: string }>();
      await setFinancialSourceActive(ctxAt(t0, owner), { source_type: t, active: true, expected_updated_at: s!.updated_at });
    }
    const teacher = ulid();
    await run("INSERT INTO teachers(id,name,gender,max_weekly_minutes,created_at,updated_at) VALUES(?1,'Fake Teacher','male',600,?2,?2)", teacher, t0);
    const partners = [...new Set(docs.map(d => d.partner))].sort();
    const fam = new Map<string, { familyId: string; sub: string }>();
    for (const [i, p] of partners.entries()) {
      const familyId = (await createCard('+2010' + String(20000000 + i))).family.id;
      const child = ulid(), sub = ulid();
      await run("INSERT INTO children(id,family_id,name,created_at,updated_at) VALUES(?1,?2,'Fake Child',?3,?3)", child, familyId, t0);
      await run("INSERT INTO subscriptions(id,child_id,family_id,teacher_id,package_id,agreed_amount,currency,start_date,schedule_tz,created_at,updated_at) VALUES(?1,?2,?3,?4,'pkg_m30_w2',1,'EGP','2025-01-01','Africa/Cairo',?5,?5)", sub, child, familyId, teacher, t0);
      fam.set(p, { familyId, sub });
    }
    const acctOf = new Map<string, string>();
    for (const [i, j] of JOURNALS.entries()) {
      const id = 'la_odoo_' + (i + 1);
      await run("INSERT INTO ledger_accounts(id,code,label,account_type,active,is_cash_type,created_at,created_by,updated_at) VALUES(?1,?2,?3,'asset',1,1,?4,'user:u_owner',?4)", id, 'odoo_cash_' + (i + 1), j, t0);
      acctOf.set(j, id);
    }

    // ---- Replay invoices + cash receipts, day by day.
    const cnByName0 = new Map(creditNotes.map(d => [d.name, d]));
    const cnTargets = new Set(invoices.flatMap(d => d.applications_in_week.filter(a => a.kind === 'credit_note').map(a => ({ doc: d, a }))).filter(({ doc, a }) => { const cn = cnByName0.get(a.counterpart!)!; return cn.case === 'credit_note_reversing_invoice' && (cn.reverses?.split(' ')[0] ?? null) === doc.name && cn.total_piastres === a.amount; }).map(x => x.doc.name));
    const zeroTotal = invoices.filter(d => d.total_piastres === 0); // Odoo allows 0-total invoices; our minimum is 1 piastre — reported, not replayed
    const invId = new Map<string, string>();
    const nextPeriod = new Map<string, string>(); // placeholder 1-day periods: Odoo carries no service period; our schema requires non-overlapping ones. Never used for posting dates.
    const opErrors: { op: string; name: string; message: string }[] = [];
    for (const day of DAYS) {
      const instant = day + 'T10:00:00.000Z'; // 12:00 Cairo (UTC+2 in Feb 2025)
      for (const d of invoices.filter(x => x.invoice_date === day && x.total_piastres > 0)) {
        const f = fam.get(d.partner)!;
        let ps = d.invoice_date;
        const used = nextPeriod.get(d.partner);
        if (used && used > ps) ps = used;
        nextPeriod.set(d.partner, addDays(ps, 1));
        try {
          // أهداف الإشعارات العكسية لازم تيجي من مسار المسودات: الإشعار الدائن عندنا بيتطلب فاتورة مدارة (مسودة مؤكدة)
          const id = cnTargets.has(d.name)
            ? (await confirmInvoiceDraft(ctxAt(instant, owner), { draft_id: (await createInvoiceDraft(ctxAt(instant, owner), { family_id: f.familyId, period_start: ps, period_end: addDays(ps, 1), due_date: d.due ?? d.invoice_date, currency: 'EGP', discount: { mode: 'amount', value: 0 }, lines: [{ subscription_id: f.sub, currency: 'EGP', amount: d.total_piastres, discount: { mode: 'amount', value: 0 } }] })).draft_id })).invoice_id
            : (await issueInvoice(ctxAt(instant, owner), { family_id: f.familyId, period_start: ps, period_end: addDays(ps, 1), due_date: d.due ?? d.invoice_date, currency: 'EGP', subtotal: d.total_piastres, discount_total: 0, total: d.total_piastres, idempotency_key: crypto.randomUUID(), lines: [{ subscription_id: f.sub, currency: 'EGP', amount: d.total_piastres, discount_amount: 0 }] })).invoice_id;
          invId.set(d.name, id);
          const e = await env.DB.prepare("SELECT id FROM events WHERE name='invoice.issued' AND json_extract(payload_json,'$.invoiceId')=?1").bind(id).first<{ id: string }>();
          await dispatchEvent(env, rt, e!.id, new Date(instant));
        } catch (e) { opErrors.push({ op: 'issue', name: d.name, message: String((e as Error).message ?? e) }); }
      }
      for (const { doc, a } of cashApps.filter(x => x.a.date === day)) {
        const target = invId.get(doc.name);
        if (!target) { opErrors.push({ op: 'pay', name: doc.name, message: 'invoice not replayed' }); continue; }
        try {
          await record(ctxAt(instant, admin), { family_id: fam.get(doc.partner)!.familyId, amount: a.amount, currency: 'EGP', paid_at: instant, idempotency_key: crypto.randomUUID(), account_id: acctOf.get(a.counterpart_journal!), allocations: [{ invoice_id: target, amount: a.amount }] });
        } catch (e) { opErrors.push({ op: 'pay', name: doc.name, message: String((e as Error).message ?? e) }); }
      }
    }

    // ---- Credit notes: only the reversing notes that settle a week invoice inside the week are representable in our model.
    const cnByName = new Map(creditNotes.map(d => [d.name, d]));
    const replayedCn: { inv: string; cn: string; amount: number }[] = [];
    for (const { doc, a } of cnApps) {
      const cn = cnByName.get(a.counterpart!)!;
      const target = cn.reverses?.split(' ')[0] ?? null; // reverses carries Odoo free text after the number; never propagated to any report
      if (cn.case === 'credit_note_reversing_invoice' && target === doc.name && cn.total_piastres === a.amount && invId.has(doc.name)) {
        const instant = a.date + 'T10:00:00.000Z';
        try {
          const c = await createCreditNote(ctxAt(instant, owner), { invoice_id: invId.get(doc.name)!, amount: a.amount, currency: 'EGP', reason_code: 'correction', idempotency_key: crypto.randomUUID() });
          await confirmCreditNote(ctxAt(instant, admin), c.credit_note_id);
          replayedCn.push({ inv: doc.name, cn: cn.name, amount: a.amount });
        } catch (e) { opErrors.push({ op: 'credit_note', name: cn.name, message: String((e as Error).message ?? e) }); }
      }
    }

    // ---- Our numbers.
    const q = async <T>(sql: string, ...b: unknown[]) => (await env.DB.prepare(sql).bind(...b).all<T>()).results;
    const one = async (sql: string) => (await env.DB.prepare(sql).first<{ c: number; t: number }>())!;
    const ourInv = await one("SELECT COUNT(*) c, COALESCE(SUM(total),0) t FROM invoices WHERE deleted_at IS NULL");
    const ourCash = await one("SELECT COUNT(*) c, COALESCE(SUM(a.amount),0) t FROM payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE p.deleted_at IS NULL");
    const ourCn = await one("SELECT COUNT(DISTINCT n.id) c, COALESCE(SUM(n.amount),0) t FROM credit_notes n JOIN credit_note_history h ON h.note_id=n.id AND h.status='confirmed'");
    const ourInvDay = await q<{ d: string; t: number }>("SELECT j.posting_date d, SUM(l.debit) t FROM journal_entries j JOIN journal_lines l ON l.entry_id=j.id JOIN ledger_accounts a ON a.id=l.account_id WHERE j.source_type='invoice' AND a.code='receivable' GROUP BY 1");
    const ourCashDayJ = await q<{ d: string; j: string; t: number }>("SELECT j.posting_date d, a.label j, SUM(l.debit) t FROM journal_entries j JOIN journal_lines l ON l.entry_id=j.id JOIN ledger_accounts a ON a.id=l.account_id WHERE j.source_type='payment' AND l.debit>0 GROUP BY 1,2");
    const ourCnDay = await q<{ d: string; t: number }>("SELECT j.posting_date d, SUM(l.debit) t FROM journal_entries j JOIN journal_lines l ON l.entry_id=j.id JOIN ledger_accounts a ON a.id=l.account_id WHERE j.source_type='credit_note' AND l.debit>0 GROUP BY 1");
    const ourStatus = new Map((await q<{ id: string; status: string }>("SELECT id, status FROM invoices")).map(r => [r.id, r.status]));

    // ---- Odoo numbers, same cuts.
    const odooInvDay = new Map(DAYS.map(d => [d, sum(invoices.filter(x => x.invoice_date === d).map(x => x.total_piastres))]));
    const odooCashDayJ = new Map<string, number>();
    for (const { a } of cashApps) odooCashDayJ.set(a.date + '|' + a.counterpart_journal, (odooCashDayJ.get(a.date + '|' + a.counterpart_journal) ?? 0) + a.amount);
    const odooCnDay = new Map<string, number>();
    for (const { a } of cnApps) odooCnDay.set(a.date, (odooCnDay.get(a.date) ?? 0) + a.amount);

    // ---- Unrepresented Odoo items (facts, with amounts — never zeroed out).
    const replayedCnNames = new Set(replayedCn.map(r => r.cn));
    const bucket = (filter: (d: Doc) => boolean) => { const xs = creditNotes.filter(filter); return { count: xs.length, total: sum(xs.map(d => d.total_piastres)) }; };
    const bStandaloneUnapplied = bucket(d => d.case === 'credit_note_standalone' && !cnApps.some(x => x.a.counterpart === d.name));
    const bStandaloneApplied = bucket(d => d.case === 'credit_note_standalone' && cnApps.some(x => x.a.counterpart === d.name));
    const bReversingOutWeek = bucket(d => d.case === 'credit_note_reversing_invoice' && !replayedCnNames.has(d.name) && !invId.has(d.reverses?.split(' ')[0] ?? ''));
    const bReversingNoSettlement = bucket(d => d.case === 'credit_note_reversing_invoice' && !replayedCnNames.has(d.name) && invId.has(d.reverses?.split(' ')[0] ?? ''));
    const reversedNoCn = invoices.filter(d => d.case === 'invoice_reversed_by_credit_note' && !replayedCn.some(r => r.inv === d.name));

    // ---- Status comparison per invoice (Odoo payment_state vs our status).
    const pairs = new Map<string, number>();
    for (const d of invoices) {
      const ours = ourStatus.get(invId.get(d.name) ?? '') ?? 'غير مرحّلة';
      const k = d.payment_state + ' → ' + ours;
      pairs.set(k, (pairs.get(k) ?? 0) + 1);
    }

    // ---- Truthful assertions: what MUST equal, equals; the known model gap is exact, not fuzzy.
    expect(opErrors).toEqual([]);
    expect(zeroTotal).toHaveLength(3); // 3 فواتير بإجمالي صفر — بند بلا مقابل، موثق في التقرير
    expect(ourInv.c).toBe(2085);
    expect(ourInv.t).toBe(112758905);
    expect(ourCash.t).toBe(36077457);
    expect(replayedCn).toHaveLength(7);
    expect(ourCn.t).toBe(20464349); // 20,531,249 − 66,900 (two standalone notes, no counterpart in our model)

    // ---- Report.
    const L: string[] = [];
    const row = (cells: (string | number)[]) => L.push('| ' + cells.join(' | ') + ' |');
    const loc = (n: number) => n.toLocaleString('en-US');
    L.push('# مقارنة أودو — الأسبوع 9–15 فبراير 2025 (Z2024، جنيه)', '');
    L.push('إعادة تشغيل أسبوع أودو كاملًا بمنطق الترحيل بتاعنا في قاعدة اختبار في الذاكرة. مفيش أي لمس للستيجينج أو الإنتاج أو أودو. الوحدة: قرش.', '');
    L.push('## الإجماليات الخمسة', '');
    row(['المقياس', 'أودو', 'واحي', 'الفرق (واحي − أودو)', 'السبب']);
    row(['---', '---:', '---:', '---:', '---']);
    const diff = (o: number, w: number) => o === w ? '0 — متطابق' : (w - o > 0 ? '+' : '') + loc(w - o);
    row(['عدد الفواتير', exp.invoices.count, ourInv.c, diff(exp.invoices.count, ourInv.c), '3 فواتير بإجمالي صفر — الحد الأدنى عندنا قرش واحد']);
    row(['إجمالي الفواتير (ق)', loc(exp.invoices.total), loc(ourInv.t), diff(exp.invoices.total, ourInv.t), '—']);
    row(['نقدية مطبقة على فواتير الأسبوع (ق)', loc(exp.cash_receipts_applied_to_week_invoices), loc(ourCash.t), diff(exp.cash_receipts_applied_to_week_invoices, ourCash.t), '—']);
    row(['إشعارات مطبقة على فواتير الأسبوع (ق)', loc(exp.credit_note_applied_to_week_invoices), loc(ourCn.t), diff(exp.credit_note_applied_to_week_invoices, ourCn.t), 'إشعاران standalone بلا فاتورة (66,900 ق) — مفيش مقابل ليهم في موديلنا']);
    row(['عدد الإشعارات / إجماليها (ق)', exp.credit_notes.count + ' / ' + loc(exp.credit_notes.total), ourCn.c + ' / ' + loc(ourCn.t), (ourCn.c - exp.credit_notes.count) + ' / ' + diff(exp.credit_notes.total, ourCn.t), 'اللي اتعاد تشغيله: 7 إشعارات عكسية بتسوّي فواتير الأسبوع جوه الأسبوع']);
    L.push('');
    L.push('## الفواتير لكل يوم (ق)', '');
    row(['اليوم', 'أودو', 'واحي', 'الفرق']);
    row(['---', '---:', '---:', '---:']);
    const ourInvDayM = new Map(ourInvDay.map(r => [r.d, r.t]));
    for (const d of DAYS) row([d, loc(odooInvDay.get(d) ?? 0), loc(ourInvDayM.get(d) ?? 0), diff(odooInvDay.get(d) ?? 0, ourInvDayM.get(d) ?? 0)]);
    L.push('');
    L.push('## النقدية لكل يوم وخزينة (ق)', '');
    row(['اليوم', 'الخزينة', 'أودو', 'واحي', 'الفرق']);
    row(['---', '---', '---:', '---:', '---:']);
    const ourCashDayJM = new Map(ourCashDayJ.map(r => [r.d + '|' + r.j, r.t]));
    for (const d of DAYS) for (const j of JOURNALS) {
      const o = odooCashDayJ.get(d + '|' + j) ?? 0, w = ourCashDayJM.get(d + '|' + j) ?? 0;
      if (o === 0 && w === 0) continue;
      row([d, j, loc(o), loc(w), diff(o, w)]);
    }
    L.push('');
    L.push('## الإشعارات المطبقة لكل يوم (ق)', '');
    row(['اليوم', 'أودو', 'واحي', 'الفرق', 'السبب']);
    row(['---', '---:', '---:', '---:', '---']);
    const ourCnDayM = new Map(ourCnDay.map(r => [r.d, r.t]));
    for (const d of DAYS) {
      const o = odooCnDay.get(d) ?? 0, w = ourCnDayM.get(d) ?? 0;
      if (o === 0 && w === 0) continue;
      row([d, loc(o), loc(w), diff(o, w), o === w ? '—' : 'إشعارات standalone بلا مقابل عندنا']);
    }
    L.push('');
    L.push('## بنود في أودو بلا مقابل عندنا (مش صفر — بنود ناقصة)', '');
    row(['البند', 'العدد', 'الإجمالي (ق)']);
    row(['---', '---:', '---:']);
    row(['إشعارات standalone غير مطبقة (مفيش إشعار من غير فاتورة في موديلنا)', bStandaloneUnapplied.count, loc(bStandaloneUnapplied.total)]);
    row(['إشعارات standalone مطبقة على فواتير الأسبوع (نفس السبب)', bStandaloneApplied.count, loc(bStandaloneApplied.total)]);
    row(['إشعارات عكسية لفواتير خارج الأسبوع (فجوة 4)', bReversingOutWeek.count, loc(bReversingOutWeek.total)]);
    row(['إشعارات عكسية لفواتير داخل الأسبوع من غير تسوية جوه الأسبوع', bReversingNoSettlement.count, loc(bReversingNoSettlement.total)]);
    row(['فواتير اتعكست بإشعارات خارج الأسبوع (حالتها عندنا: مفتوحة)', reversedNoCn.length, loc(sum(reversedNoCn.map(d => d.total_piastres)))]);
    row(['فواتير بإجمالي صفر (أقل من الحد الأدنى عندنا — قرش واحد)', zeroTotal.length, '0']);
    L.push('');
    L.push('## بنود عندنا مش في أودو', '');
    L.push(opErrors.length === 0 && ourInv.c === 2088 ? 'ولا بند: كل اللي اتسجّل عندنا مصدره مستند من الملف.' : 'شوف أخطاء التشغيل تحت.');
    L.push('');
    L.push('## حالة كل فاتورة (أودو ← واحي)', '');
    row(['حالة أودو ← حالتنا', 'العدد', 'التفسير']);
    row(['---', '---:', '---']);
    const pairReason = (k: string) =>
      k === 'paid → open' || k === 'paid → partial' ? 'اتسدّت بعد 15 فبراير أو بإشعار standalone — فجوة 5 / بند بلا مقابل' :
      k === 'reversed → paid' ? 'الإشعار العكسي عندنا بيسفّر المديونية فبتظهر «مسددة» — فرق موديل، الرصيد صفر في الاتنين' :
      k === 'reversed → open' ? 'اتعكست بإشعار خارج الأسبوع — فجوة 4' : '—';
    for (const [k, c] of [...pairs.entries()].sort((a, b) => b[1] - a[1])) row([k, c, pairReason(k)]);
    L.push('');
    L.push('## الفجوات الخمس المسجلة (مش مغطاة — وده مؤكد من البيانات)', '');
    L.push('1. فواتير غير مسددة: مفيش في الأسبوع (كل residual صفر). المقارنة متشالش على الحالة النهائية.');
    L.push('2. فواتير مسددة جزئيًا: مفيش حالة جزئية نهائية في الملف.');
    L.push('3. رد نقدي: غير قابل للتحديد — الإشعارات الـ standalone مفيهاش إثبات رد نقدي.');
    L.push('4. إشعارات جزئية: الفاتورة الأصلية خارج الأسبوع (' + bReversingOutWeek.count + ' إشعار).');
    L.push('5. مدفوعات بعد 15 فبراير مش في الملف: 273 فاتورة مطبق عليها أقل من إجماليها. المقارنة على المتبقي النهائي متشالة.');
    L.push('');
    L.push('## ملاحظات تنفيذ', '');
    L.push('- نظامنا بيفرض فترة خدمة غير متداخلة لكل أسرة؛ أودو مفيهوش فترة خدمة. اتخصصت فترات placeholder من يوم واحد متسلسلة لكل أسرة — مبتأثرش في تواريخ الترحيل ولا الإجماليات (الترحيل على تاريخ العملية).');
    L.push('- الخزائن الخمس اتعملت كحسابات نقدية (asset, cash type) وربطت بمدفوعاتها باسم اليومية من الملف.');
    L.push('- مقارنة الإجماليات تحت ساعة واحدة ثابتة: الترحيل عندنا على تاريخ العملية (توقيت القاهرة)، زي ما الـ handoff بيقول.');
    L.push('- نص reverses الحر في 3 إشعارات فيه رموز مرجعية خام — مش منقول لأي تقرير.');
    if (opErrors.length) { L.push('', '## أخطاء تشغيل أثناء إعادة التشغيل', ''); for (const e of opErrors.slice(0, 30)) L.push('- ' + e.op + ' ' + e.name + ': ' + e.message); }
    console.log('REPORT-BEGIN');
    for (const line of L) console.log(line);
    console.log('REPORT-END');

    console.log('COMPARISON SUMMARY', JSON.stringify({ ourInv, ourCash, ourCn, replayedCn: replayedCn.length, opErrors: opErrors.length, pairs: Object.fromEntries(pairs) }));
  });
});
