// المرحلة ٤ — لينكات الدفع (CLAUDE.md §٨ billing «لينكات الدفع صعبة (مرحلة ٤)» + docs/PAYMENT-GATEWAY-EXTENSION.md).
// - الربط بـ PayPal من شاشة الإعدادات (قاعدة v2.3): Client ID والـ Secret مشفرين، write-only، للمالك بس. الاختبار job.
// - اللينك لفاتورة USD مفتوحة: المبلغ = المتبقي عليها وقت الإنشاء. الإنشاء والمتابعة والإلغاء كلها jobs بعد الطلب.
// - الدفع بيتأكد من PayPal نفسه (قراءة حالة الفاتورة عنده) — مش من redirect المتصفح. ساعتها بيطلع `paylink.paid`
//   ووحدة billing بتعمل «طلب دفعة» مستني تأكيد الإدارة (الخيار A في Q32 — مراجعة بشرية). الوحدة دي مبتكتبش في جداول الفلوس.
// - فاتورة اتدفعت يدوي أو اتلغت أو المتبقي اتغير ← اللينك بيتلغي عند PayPal تلقائي.
import { REASON_TEXT } from '../../shared/reason-text';
import { ApiError, type Authorization } from '../../contracts/api';
import { productionOutboundOnly } from '../../integrations/outbound-guard';
import type { EventHandler, HandlerCtx, HandlerTx, JobBatchResult, JobRecord, PeriodicHook, Tx } from '../../contracts/module';
import type { Env } from '../../worker/env';
import { ulid } from '../../shared/ulid';
import { cairoToday } from '../../shared/time';
import { readConfig } from '../../config/read';
import { systemAlertStatements } from '../../worker/alerts';
import { ACTIVE_USER_WITH_ROLE_SQL, getUserRef } from '../core/queries';
import { CANONICAL_FAMILY_SQL, FAMILY_AND_MERGED_SQL, getFamilyScoped, mergePath } from '../families/queries';
import { invoiceRows, LIVE_FAMILY_SQL } from '../billing/queries';
import { integrationKeyAvailable, openIntegrationValue, sealIntegrationValue } from '../../integrations/credential-crypto';
import { paypalClient, PayPalError, validClientId, validSecret, type Fetcher, type PayPalClient, type PayPalMode } from '../../integrations/paypal';

export const PAYLINK_TEST_JOB = 'paylinks.test';
export const PAYLINK_CREATE_JOB = 'paylinks.create';
export const PAYLINK_POLL_JOB = 'paylinks.poll';
export const PAYLINK_CANCEL_JOB = 'paylinks.cancel';
export const POLL_BATCH = 20;
/** إلغاء مستني أكتر من كده من غير تأكيد من PayPal بيتقفل «محتاج مراجعة». */
export const CANCEL_GIVE_UP_HOURS = 24;
/** اللينك بيفضل مفتوح ٣٠ يوم وبعدها بيتلغي عند PayPal. */
export const LINK_TTL_DAYS = 30;
/** مواعيد المتابعة (دقايق) بعد كل فحص — بعدها كل ١٢ ساعة. */
const BACKOFF_MIN = [10, 20, 30, 60, 120, 240, 480];
export const nextCheck = (now: Date, checks: number) => new Date(now.getTime() + (BACKOFF_MIN[checks] ?? 720) * 60_000).toISOString();
export const GATEWAY_ACTOR = 'service:gateway_paypal';

const ID = 'paypal', TABLE = 'paypal_credentials', P = 'paypal';
export interface Stored {
  revision: string; client_id_ciphertext: string | null; secret_ciphertext: string | null; mode: PayPalMode; enabled: number;
  test_job_id: string | null; test_status: 'testing' | 'connected' | 'failed' | null; test_error: string | null; tested_at: string | null; updated_at: string;
}
export interface LinkRow {
  id: string; family_id: string; invoice_id: string; mode: PayPalMode; amount: number; currency: 'USD'; status: string;
  provider_invoice_id: string | null; url: string | null; provider_txn_id: string | null; error: string | null;
  attempts: number; checks: number; next_check_at: string | null; expires_at: string; opened_at: string | null; paid_at: string | null; created_at: string;
}
export interface Ctx { db: D1Database; tx: Tx; auth: Authorization; now: Date }
export const readConnection = (db: D1Database) => db.prepare(`SELECT * FROM ${TABLE} WHERE id = ?1`).bind(ID).first<Stored>();
const invalid = (m: string): never => { throw new ApiError('validation', m); };

let injected: Fetcher | undefined;
/** fetch وهمي للتيستات — local من غيره مفيش اتصال خالص. */
export function setPayPalFetcher(f: Fetcher | undefined) { injected = f; }

async function owner(ctx: Ctx, write = false) {
  const p = ctx.auth.principal;
  if (ctx.auth.permission !== 'settings.manage' || ctx.auth.scope !== 'all' || p.kind !== 'user' || p.role !== 'owner') throw new ApiError('forbidden', 'owner required');
  const u = await getUserRef(ctx.db, p.userId);
  if (!u?.active || u.role !== 'owner') throw new ApiError('forbidden', 'owner required');
  if (write) ctx.tx.assert(ACTIVE_USER_WITH_ROLE_SQL, [p.userId, 'owner']);
}
function guardRevision(tx: HandlerTx, s: Stored | null) {
  if (!s) tx.assert(`SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM ${TABLE} WHERE id = ?1)`, [ID]);
  else tx.assert(`SELECT 1 FROM ${TABLE} WHERE id = ?1 AND revision = ?2`, [ID, s.revision]);
}

// ===== الحالة (من غير أي قيمة سرية) =====
async function view(env: Env, db: D1Database, s: Stored | null) {
  const counts = (await db.prepare('SELECT status, COUNT(*) AS n FROM payment_links WHERE deleted_at IS NULL GROUP BY status').all<{ status: string; n: number }>()).results;
  return {
    configured: !!s?.secret_ciphertext, key_available: integrationKeyAvailable(env), mode: s?.mode ?? 'sandbox', enabled: s?.enabled === 1,
    test_status: s?.test_status ?? 'not_tested', test_error: s?.test_error ?? null, tested_at: s?.tested_at ?? null,
    links: Object.fromEntries(counts.map((r) => [r.status, r.n])) as Record<string, number>,
  };
}
export async function connectionStatus(ctx: Ctx, env: Env) { await owner(ctx); return view(env, ctx.db, await readConnection(ctx.db)); }

export async function saveConnection(ctx: Ctx, env: Env, input: Record<string, unknown>) {
  await owner(ctx, true);
  if (Object.keys(input).some((k) => !['client_id', 'secret', 'mode', 'enabled'].includes(k))) invalid('unexpected fields');
  if (!integrationKeyAvailable(env)) throw new ApiError('conflict', 'encryption key unavailable on the server (INTEGRATION_ENC_KEY)');
  const old = await readConnection(ctx.db);
  const hasNew = input.client_id !== undefined || input.secret !== undefined;
  if (hasNew && (!validClientId(typeof input.client_id === 'string' ? input.client_id.trim() : '') || !validSecret(typeof input.secret === 'string' ? input.secret.trim() : ''))) invalid('PayPal Client ID and Secret are both required');
  if (!hasNew && !old?.secret_ciphertext) invalid('PayPal Client ID and Secret are required');
  let mode: PayPalMode = old?.mode ?? 'sandbox';
  if (input.mode !== undefined) { if (input.mode !== 'sandbox' && input.mode !== 'live') invalid('mode: sandbox / live'); mode = input.mode as PayPalMode; }
  let enabled = old?.enabled ?? 0;
  if (input.enabled !== undefined) { if (typeof input.enabled !== 'boolean') invalid('enabled must be true/false'); enabled = input.enabled ? 1 : 0; }
  const revision = ulid(), at = ctx.now.toISOString();
  let cid: string, sec: string;
  try {
    // القيم متشفرة بـ AAD فيه الـ revision ← لو مفيش جديد بنعيد تشفير القديم بالـ revision الجديد.
    const plainId = hasNew ? (input.client_id as string).trim() : await openIntegrationValue(env, P, 'client_id:' + old!.revision, old!.client_id_ciphertext!);
    const plainSec = hasNew ? (input.secret as string).trim() : await openIntegrationValue(env, P, 'secret:' + old!.revision, old!.secret_ciphertext!);
    cid = await sealIntegrationValue(env, P, 'client_id:' + revision, plainId);
    sec = await sealIntegrationValue(env, P, 'secret:' + revision, plainSec);
  } catch { throw new ApiError('internal', 'paypal connection unavailable'); }
  const credsChanged = hasNew || mode !== old?.mode;
  guardRevision(ctx.tx, old);
  const audit = { entity: TABLE, entityId: ID, action: old ? 'update' : 'connect', after: { credentials_replaced: hasNew, mode, enabled: enabled === 1 } };
  const params = [ID, revision, cid, sec, mode, enabled, ctx.tx.actor, at, credsChanged ? 1 : 0];
  if (old) ctx.tx.run(
    `UPDATE ${TABLE} SET revision = ?2, client_id_ciphertext = ?3, secret_ciphertext = ?4, mode = ?5, enabled = ?6, updated_by = ?7, updated_at = ?8,
       test_status = CASE WHEN ?9 = 1 THEN NULL ELSE test_status END, test_error = CASE WHEN ?9 = 1 THEN NULL ELSE test_error END, test_job_id = CASE WHEN ?9 = 1 THEN NULL ELSE test_job_id END
     WHERE id = ?1`, params, audit);
  else ctx.tx.run(`INSERT INTO ${TABLE} (id, revision, client_id_ciphertext, secret_ciphertext, mode, enabled, updated_by, updated_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE ?9 IN (0, 1)`, params, audit);
  await ctx.tx.commit();
  return view(env, ctx.db, await readConnection(ctx.db));
}

export async function disconnect(ctx: Ctx, env: Env) {
  await owner(ctx, true);
  const old = await readConnection(ctx.db);
  if (!old) return view(env, ctx.db, null);
  guardRevision(ctx.tx, old);
  ctx.tx.run(`UPDATE ${TABLE} SET revision = ?2, client_id_ciphertext = NULL, secret_ciphertext = NULL, enabled = 0, test_status = NULL, test_error = NULL, test_job_id = NULL, updated_by = ?3, updated_at = ?4 WHERE id = ?1`,
    [ID, ulid(), ctx.tx.actor, ctx.now.toISOString()], { entity: TABLE, entityId: ID, action: 'disconnect', after: { configured: false } });
  await ctx.tx.commit();
  return view(env, ctx.db, await readConnection(ctx.db));
}

export async function queueTest(ctx: Ctx, env: Env) {
  await owner(ctx, true);
  const s = await readConnection(ctx.db);
  if (!s?.secret_ciphertext) throw new ApiError('conflict', REASON_TEXT.paylink_state, 'paylink_state');
  if (s.test_status === 'testing') return view(env, ctx.db, s);
  guardRevision(ctx.tx, s);
  const job = ctx.tx.enqueueJob(PAYLINK_TEST_JOB, { revision: s.revision });
  ctx.tx.run(`UPDATE ${TABLE} SET test_job_id = ?2, test_status = 'testing', test_error = NULL, updated_at = ?3 WHERE id = ?1`, [ID, job, ctx.now.toISOString()],
    { entity: TABLE, entityId: ID, action: 'test_connection', after: { job } });
  await ctx.tx.commit();
  return view(env, ctx.db, await readConnection(ctx.db));
}

export async function client(env: Env, s: Stored | null): Promise<PayPalClient | null> {
  if (!s?.client_id_ciphertext || !s.secret_ciphertext || !integrationKeyAvailable(env)) return null;
  if (env.APP_ENV === 'local' && !injected) return null; // local/tests: مفيش اتصال حقيقي من غير fetch وهمي
  if (s.mode === 'live' && !productionOutboundOnly(env, !!injected)) return null; // PayPal live إنتاج-بس: staging sandbox بس حتى مع السويتش (Dot 14)
  try {
    const clientId = await openIntegrationValue(env, P, 'client_id:' + s.revision, s.client_id_ciphertext);
    const secret = await openIntegrationValue(env, P, 'secret:' + s.revision, s.secret_ciphertext);
    return paypalClient({ clientId, secret, mode: s.mode }, injected);
  } catch { return null; }
}

export async function runTest(job: JobRecord, ctx: HandlerCtx): Promise<JobBatchResult> {
  const p = job.payload as { revision?: unknown } | null;
  const s = await readConnection(ctx.env.DB);
  if (!s || s.revision !== p?.revision || s.test_job_id !== job.id) return { cursor: 'superseded', done: true };
  let status: 'connected' | 'failed' = 'failed', error: string | null = null;
  const c = await client(ctx.env, s);
  if (!c) error = 'not_configured';
  else { try { await c.test(); status = 'connected'; } catch (e) { error = e instanceof PayPalError ? e.code : 'network'; } }
  ctx.tx.assert(`SELECT 1 FROM ${TABLE} WHERE id = ?1 AND revision = ?2 AND test_job_id = ?3`, [ID, s.revision, job.id]);
  ctx.tx.run(`UPDATE ${TABLE} SET test_status = ?2, test_error = ?3, tested_at = ?4, updated_at = ?4 WHERE id = ?1`, [ID, status, error, ctx.now.toISOString()],
    { entity: TABLE, entityId: ID, action: 'test_result', after: { status, error } });
  return { cursor: status, done: true };
}

// ===== اللينكات =====
const VIEW_COLS = 'id, family_id, invoice_id, mode, amount, currency, status, url, error, expires_at, opened_at, paid_at, created_at';
export type LinkView = Pick<LinkRow, 'id' | 'family_id' | 'invoice_id' | 'mode' | 'amount' | 'currency' | 'status' | 'url' | 'error' | 'expires_at' | 'opened_at' | 'paid_at' | 'created_at'>;

/** المبيعات (عملاؤه بس) والإدارة والمالك — نفس صلاحية «تسجيل دفعة». */
async function scopedFamily(ctx: Ctx, familyId: string) {
  const a = ctx.auth;
  if (a.permission !== 'billing.recordPayment' || (a.scope !== 'all' && a.scope !== 'own') || a.principal.kind !== 'user') throw new ApiError('forbidden', 'payment links require a staff user');
  try { return await getFamilyScoped(ctx.db, a, familyId); } catch (e) { if (e instanceof ApiError && e.code === 'not_found') throw new ApiError('not_found', 'family not found'); throw e; }
}

export async function listForFamily(ctx: Ctx, familyId: string) {
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(familyId)) invalid('invalid family');
  await scopedFamily(ctx, familyId);
  const s = await readConnection(ctx.db);
  const links = (await ctx.db.prepare(`SELECT ${VIEW_COLS} FROM payment_links WHERE family_id IN ${FAMILY_AND_MERGED_SQL} AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 50`).bind(familyId).all<LinkView>()).results;
  // الفواتير اللي ينفع يتعملها لينك: USD مفتوحة/جزئية ومفيش لينك شغال عليها.
  const open = (await ctx.db.prepare(
    `SELECT i.id, i.due_date, i.period_start, i.period_end, i.currency FROM invoices i WHERE i.family_id IN ${FAMILY_AND_MERGED_SQL} AND i.deleted_at IS NULL AND i.status IN ('open', 'partial') AND i.currency = 'USD'
       AND NOT EXISTS (SELECT 1 FROM payment_links l WHERE l.invoice_id = i.id AND l.status IN ('creating', 'open', 'cancelling')) ORDER BY i.due_date, i.id LIMIT 20`,
  ).bind(familyId).all<{ id: string; due_date: string | null; period_start: string | null; period_end: string | null; currency: string }>()).results;
  const rows = await invoiceRows(ctx.db, open.map((i) => i.id));
  const bal = new Map(rows.map((r) => [r.id, r.total - r.allocated]));
  return { enabled: s?.enabled === 1 && !!s.secret_ciphertext, links, invoices: open.map((i) => ({ ...i, balance: bal.get(i.id) ?? 0 })).filter((i) => i.balance > 0) };
}

/** الشروط الثابتة للفاتورة: USD، مفتوحة/جزئية، الأسرة حية، وفيه متبقي. */
async function payableInvoice(db: D1Database, invoiceId: string) {
  const [i] = await invoiceRows(db, [invoiceId]);
  if (!i || i.currency !== 'USD' || !(i.status === 'open' || i.status === 'partial')) return null;
  const balance = i.total - i.allocated;
  if (!Number.isSafeInteger(balance) || balance <= 0) return null;
  return { ...i, balance };
}

function insertLink(tx: HandlerTx, i: { id: string; family_id: string; balance: number }, mode: PayPalMode, now: Date) {
  const id = ulid(), at = now.toISOString();
  const expires = new Date(now.getTime() + LINK_TTL_DAYS * 86_400_000).toISOString();
  tx.assert(LIVE_FAMILY_SQL, [i.family_id]);
  tx.assert("SELECT 1 FROM invoices WHERE id = ?1 AND family_id = ?2 AND status IN ('open', 'partial') AND currency = 'USD' AND deleted_at IS NULL", [i.id, i.family_id]);
  tx.run(`INSERT INTO payment_links (id, family_id, invoice_id, provider, mode, amount, currency, status, expires_at, created_at, created_by, updated_at)
          VALUES (?1, ?2, ?3, 'paypal', ?4, ?5, 'USD', 'creating', ?6, ?7, ?8, ?7)`,
    [id, i.family_id, i.id, mode, i.balance, expires, at, tx.actor], { entity: 'payment_links', entityId: id, action: 'create', after: { invoice_id: i.id, amount: i.balance, currency: 'USD', mode } });
  tx.enqueueJob(PAYLINK_CREATE_JOB, { link_id: id });
  return id;
}

export async function createLink(ctx: Ctx, input: Record<string, unknown>) {
  if (Object.keys(input).some((k) => k !== 'invoice_id') || typeof input.invoice_id !== 'string' || !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(input.invoice_id)) invalid('invoice_id required');
  const s = await readConnection(ctx.db);
  if (!s?.enabled || !s.secret_ciphertext) throw new ApiError('conflict', REASON_TEXT.paylink_state, 'paylink_state');
  const i = await payableInvoice(ctx.db, input.invoice_id as string);
  if (!i) throw new ApiError('conflict', 'only an open USD invoice with a balance can get a payment link');
  await scopedFamily(ctx, i.family_id);
  const live = await ctx.db.prepare("SELECT 1 FROM payment_links WHERE invoice_id = ?1 AND status IN ('creating', 'open', 'cancelling')").bind(i.id).first();
  if (live) throw new ApiError('conflict', REASON_TEXT.paylink_state, 'paylink_state');
  const id = insertLink(ctx.tx, i, s.mode, ctx.now);
  try { await ctx.tx.commit(); } catch (e) { if (/UNIQUE constraint failed: payment_links/.test(String(e))) throw new ApiError('conflict', REASON_TEXT.paylink_state, 'paylink_state'); throw e; }
  return ctx.db.prepare(`SELECT ${VIEW_COLS} FROM payment_links WHERE id = ?1`).bind(id).first<LinkView>();
}

export async function cancelLink(ctx: Ctx, id: string) {
  const l = await ctx.db.prepare('SELECT * FROM payment_links WHERE id = ?1 AND deleted_at IS NULL').bind(id).first<LinkRow>();
  if (!l) throw new ApiError('not_found', 'link not found');
  await scopedFamily(ctx, (await mergePath(ctx.db, l.family_id)).at(-1)!);
  if (l.status === 'cancelling') {
    // DEF-4: إلغاء عالق ← إعادة محاولة صريحة (نفس job الإلغاء) بدل 409. بتتسجل في سجل التغييرات، والـjob نفسه idempotent.
    ctx.tx.assert("SELECT 1 FROM payment_links WHERE id = ?1 AND status = 'cancelling'", [l.id]);
    ctx.tx.run("UPDATE payment_links SET next_check_at = NULL WHERE id = ?1 AND status = 'cancelling'", [l.id], // من غير ما نلمس updated_at: مهلة الـ24 ساعة بتتحسب من أول إلغاء، مش من آخر محاولة
      
      { entity: 'payment_links', entityId: l.id, action: 'cancel_retry', after: {} });
    ctx.tx.enqueueJob(PAYLINK_CANCEL_JOB, {});
    await ctx.tx.commit();
    return ctx.db.prepare(`SELECT ${VIEW_COLS} FROM payment_links WHERE id = ?1`).bind(id).first<LinkView>();
  }
  if (l.status !== 'open') throw new ApiError('conflict', REASON_TEXT.paylink_state, 'paylink_state');
  markCancelling(ctx.tx, l, ctx.now, 'cancelled_by_staff');
  ctx.tx.enqueueJob(PAYLINK_CANCEL_JOB, {});
  await ctx.tx.commit();
  return ctx.db.prepare(`SELECT ${VIEW_COLS} FROM payment_links WHERE id = ?1`).bind(id).first<LinkView>();
}

/** DEF-4: إنهاء يدوي للينك عالق في «بيتلغي». للمالك أو أمين الحسابات، بسبب مكتوب. اللينك بيتحول لـ«محتاج مراجعة» (external)،
 *  يعني الفاتورة تتفك، بس عندنا مفيش تأكيد إنه اتلغى عند PayPal: المسؤول لازم يتأكد من PayPal نفسه إن اللينك مش شغال. */
export async function forceCloseLink(ctx: Ctx, id: string, input: Record<string, unknown>) {
  const p = ctx.auth.principal;
  if (p.kind !== 'user' || (p.role !== 'owner' && p.role !== 'admin')) throw new ApiError('forbidden', 'not permitted', 'not_permitted');
  if (Object.keys(input).some((k) => k !== 'reason')) invalid('unexpected fields');
  const why = input.reason;
  if (typeof why !== 'string' || why.trim() !== why || why.length < 3 || why.length > 300) throw new ApiError('validation', 'reason required', 'field_invalid_format', 'reason');
  const l = await ctx.db.prepare('SELECT * FROM payment_links WHERE id = ?1 AND deleted_at IS NULL').bind(id).first<LinkRow>();
  if (!l) throw new ApiError('not_found', 'link not found');
  await scopedFamily(ctx, (await mergePath(ctx.db, l.family_id)).at(-1)!);
  if (l.status !== 'cancelling') throw new ApiError('conflict', 'only a stuck cancelling link can be closed manually', 'invalid_state');
  const at = ctx.now.toISOString();
  ctx.tx.assert("SELECT 1 FROM payment_links WHERE id = ?1 AND status = 'cancelling'", [l.id]);
  ctx.tx.run("UPDATE payment_links SET status = 'external', error = 'closed_manually', closed_at = ?2, next_check_at = NULL, updated_at = ?2 WHERE id = ?1 AND status = 'cancelling'", [l.id, at],
    { entity: 'payment_links', entityId: l.id, action: 'force_close', after: { reason: why, previous_status: 'cancelling' } });
  await ctx.tx.commit();
  return ctx.db.prepare(`SELECT ${VIEW_COLS} FROM payment_links WHERE id = ?1`).bind(id).first<LinkView>();
}

function markCancelling(tx: HandlerTx, l: LinkRow, now: Date, why: string) {
  tx.run("UPDATE payment_links SET status = 'cancelling', error = ?2, next_check_at = NULL, updated_at = ?3 WHERE id = ?1 AND status = 'open'", [l.id, why, now.toISOString()],
    { entity: 'payment_links', entityId: l.id, action: 'cancel', after: { reason: why } });
}

// ===== jobs =====
export async function runCreate(job: JobRecord, ctx: HandlerCtx): Promise<JobBatchResult> {
  const linkId = (job.payload as { link_id?: unknown } | null)?.link_id;
  const l = typeof linkId === 'string' ? await ctx.env.DB.prepare('SELECT * FROM payment_links WHERE id = ?1').bind(linkId).first<LinkRow>() : null;
  if (!l || l.status !== 'creating') return { cursor: 'superseded', done: true };
  const at = ctx.now.toISOString();
  const s = await readConnection(ctx.env.DB);
  const fail = (code: string): JobBatchResult => {
    ctx.tx.run("UPDATE payment_links SET status = 'failed', error = ?2, attempts = attempts + 1, closed_at = ?3, updated_at = ?3 WHERE id = ?1 AND status = 'creating'", [l.id, code.slice(0, 120), at],
      { entity: 'payment_links', entityId: l.id, action: 'failed', after: { error: code } });
    return { cursor: 'failed', done: true };
  };
  if (!s?.enabled || s.mode !== l.mode) return fail('disabled');
  // الفاتورة لسه زي ما هي؟ (اتدفعت يدوي أو اتغيرت قبل ما اللينك يتعمل)
  const i = await payableInvoice(ctx.env.DB, l.invoice_id);
  if (!i || i.balance !== l.amount) return fail('invoice_changed');
  const c = await client(ctx.env, s);
  if (!c) return fail('not_configured');
  const period = await ctx.env.DB.prepare('SELECT period_start, period_end FROM invoices WHERE id = ?1').bind(l.invoice_id).first<{ period_start: string | null; period_end: string | null }>();
  try {
    const r = await c.createInvoiceLink({
      invoiceNumber: 'WAHY-' + l.id, amountMinor: l.amount, currency: 'USD',
      description: 'Wahy Academy tuition' + (period?.period_start ? ` (${period.period_start}${period.period_end ? ' to ' + period.period_end : ''})` : ''),
      note: 'Thank you for learning with Wahy Academy.',
    });
    ctx.tx.assert("SELECT 1 FROM payment_links WHERE id = ?1 AND status = 'creating'", [l.id]);
    ctx.tx.run("UPDATE payment_links SET status = 'open', provider_invoice_id = ?2, url = ?3, opened_at = ?4, next_check_at = ?5, attempts = attempts + 1, error = NULL, updated_at = ?4 WHERE id = ?1 AND status = 'creating'",
      [l.id, r.providerInvoiceId, r.url, at, nextCheck(ctx.now, 0)], { entity: 'payment_links', entityId: l.id, action: 'opened', after: { provider_invoice_id: r.providerInvoiceId } });
    ctx.tx.emit('paylink.opened', { linkId: l.id, familyId: l.family_id, invoiceId: l.invoice_id });
    return { cursor: 'open', done: true };
  } catch (e) {
    const err = e instanceof PayPalError ? e : new PayPalError('network', true);
    if (err.retryable && job.attempts < 3) throw new Error('paypal create failed: ' + err.code);
    return fail(err.code);
  }
}

type Outcome = { kind: 'paid'; txnId: string } | { kind: 'external'; why: string } | { kind: 'cancelled' } | { kind: 'waiting' };
async function outcome(c: PayPalClient, l: LinkRow): Promise<Outcome> {
  const st = await c.getInvoice(l.provider_invoice_id!);
  if (st.status === 'PAID' || st.status === 'MARKED_AS_PAID' || st.status === 'PARTIALLY_PAID') {
    if (st.status !== 'PAID' || !st.paid?.txnId) return { kind: 'external', why: st.status === 'PARTIALLY_PAID' ? 'partially_paid' : 'marked_paid_outside' };
    if (st.paid.amountMinor !== l.amount || st.paid.currency !== l.currency) return { kind: 'external', why: 'amount_mismatch' };
    return { kind: 'paid', txnId: st.paid.txnId };
  }
  if (st.status === 'CANCELLED') return { kind: 'cancelled' };
  if (st.status === 'REFUNDED' || st.status === 'PARTIALLY_REFUNDED' || st.status === 'MARKED_AS_REFUNDED') return { kind: 'external', why: 'refunded_at_provider' };
  return { kind: 'waiting' };
}
function applyOutcome(ctx: HandlerCtx, l: LinkRow, o: Outcome, alerts: string[]) {
  const at = ctx.now.toISOString(), tx = ctx.tx;
  const guard = (status: string) => tx.assert('SELECT 1 FROM payment_links WHERE id = ?1 AND status = ?2', [l.id, status]);
  if (o.kind === 'paid') {
    guard(l.status);
    tx.run("UPDATE payment_links SET status = 'paid', provider_txn_id = ?2, paid_at = ?3, closed_at = ?3, next_check_at = NULL, checks = checks + 1, updated_at = ?3 WHERE id = ?1",
      [l.id, o.txnId, at], { entity: 'payment_links', entityId: l.id, action: 'paid', after: { amount: l.amount, currency: l.currency } });
    tx.emit('paylink.paid', { linkId: l.id, familyId: l.family_id, invoiceId: l.invoice_id, amountMinor: l.amount, currency: l.currency, providerTxnId: o.txnId });
  } else if (o.kind === 'external') {
    guard(l.status);
    tx.run("UPDATE payment_links SET status = 'external', error = ?2, closed_at = ?3, next_check_at = NULL, checks = checks + 1, updated_at = ?3 WHERE id = ?1", [l.id, o.why, at],
      { entity: 'payment_links', entityId: l.id, action: 'external', after: { reason: o.why } });
    alerts.push(o.why);
  } else if (o.kind === 'cancelled') {
    guard(l.status);
    tx.run("UPDATE payment_links SET status = 'cancelled', closed_at = ?2, next_check_at = NULL, checks = checks + 1, updated_at = ?2 WHERE id = ?1", [l.id, at],
      { entity: 'payment_links', entityId: l.id, action: 'cancelled', after: {} });
  }
}

/** DEF-4: إلغاء مستني أكتر من CANCEL_GIVE_UP_HOURS من غير ما يتأكد ← «محتاج مراجعة» + تنبيه، فالفاتورة مبتتحبسش للأبد. بيشتغل حتى لو الربط مش متظبط. */
export async function giveUpStuckCancels(env: Env, tx: HandlerCtx['tx'], now: Date): Promise<number> {
  const at = now.toISOString();
  const stuck = (await env.DB.prepare("SELECT id FROM payment_links WHERE deleted_at IS NULL AND status = 'cancelling' AND updated_at <= ?1 ORDER BY id LIMIT ?2")
    .bind(new Date(now.getTime() - CANCEL_GIVE_UP_HOURS * 3_600_000).toISOString(), POLL_BATCH).all<{ id: string }>()).results;
  for (const x of stuck) tx.run("UPDATE payment_links SET status = 'external', error = 'cancel_unconfirmed', closed_at = ?2, next_check_at = NULL, updated_at = ?2 WHERE id = ?1 AND status = 'cancelling'", [x.id, at],
    { entity: 'payment_links', entityId: x.id, action: 'cancel_unconfirmed', after: { after_hours: CANCEL_GIVE_UP_HOURS } });
  if (stuck.length) await env.DB.batch(systemAlertStatements(env.DB, {
    dedupeKey: 'paylinks_attention:' + cairoToday(now),
    title: 'لينكات الدفع: فيه لينك إلغاءه ما اتأكدش عند PayPal فاتقفل «محتاج مراجعة» — تأكد من PayPal إنه مش شغال (افتح صفحة الأسرة)',
    actor: tx.actor, now,
  })).catch(() => console.error('paylinks alert failed'));
  return stuck.length;
}

/** متابعة اللينكات المفتوحة (دفعة صغيرة كل مرة) + تنفيذ الإلغاء. */
export async function runPoll(_job: JobRecord, ctx: HandlerCtx): Promise<JobBatchResult> {
  const { env, tx, now } = ctx, at = now.toISOString();
  const s = await readConnection(env.DB);
  const c = await client(env, s);
  const stuck = await giveUpStuckCancels(env, tx, now);
  if (!c) return { cursor: stuck ? 'cancel_unconfirmed' : 'not_configured', done: true };
  const rows = (await env.DB.prepare(
    `SELECT * FROM payment_links WHERE deleted_at IS NULL AND ((status = 'open' AND (next_check_at IS NULL OR next_check_at <= ?1)) OR status = 'cancelling') ORDER BY next_check_at, id LIMIT ?2`,
  ).bind(at, POLL_BATCH).all<LinkRow>()).results;
  const alerts: string[] = [];
  for (const l of rows) {
    if (!l.provider_invoice_id) continue;
    try {
      let o = await outcome(c, l);
      if (o.kind === 'waiting') {
        // الفاتورة عندنا اتغيرت (دفعة يدوية، إلغاء، دمج) أو اللينك خلص وقته ← يتلغي عند PayPal.
        const i = await payableInvoice(env.DB, l.invoice_id);
        const stale = !i || i.balance !== l.amount || l.expires_at <= at;
        if (l.status === 'open' && stale) {
          await c.cancelInvoice(l.provider_invoice_id);
          o = { kind: 'cancelled' };
          tx.run("UPDATE payment_links SET error = ?2 WHERE id = ?1", [l.id, l.expires_at <= at ? 'expired' : 'invoice_changed'], { entity: 'payment_links', entityId: l.id, action: 'auto_cancel', after: { reason: l.expires_at <= at ? 'expired' : 'invoice_changed' } });
        } else if (l.status === 'cancelling') {
          await c.cancelInvoice(l.provider_invoice_id);
          o = { kind: 'cancelled' };
        }
      }
      if (o.kind === 'waiting') {
        tx.run('UPDATE payment_links SET checks = checks + 1, next_check_at = ?2, updated_at = ?3 WHERE id = ?1 AND status = ?4', [l.id, nextCheck(now, l.checks + 1), at, l.status],
          { entity: 'payment_links', entityId: l.id, action: 'checked', after: { checks: l.checks + 1 } });
      } else applyOutcome(ctx, l, o, alerts);
    } catch (e) {
      const err = e instanceof PayPalError ? e : new PayPalError('network', true);
      if (err.code === 'not_found') {
        tx.run("UPDATE payment_links SET status = 'failed', error = 'not_found_at_provider', closed_at = ?2, next_check_at = NULL, updated_at = ?2 WHERE id = ?1 AND status = ?3", [l.id, at, l.status],
          { entity: 'payment_links', entityId: l.id, action: 'failed', after: { error: 'not_found_at_provider' } });
      } else {
        tx.run('UPDATE payment_links SET error = ?2, next_check_at = ?3, updated_at = ?4 WHERE id = ?1 AND status = ?5', [l.id, err.code.slice(0, 120), nextCheck(now, Math.max(l.checks, 3)), at, l.status],
          { entity: 'payment_links', entityId: l.id, action: 'check_failed', after: { error: err.code } });
        if (!err.retryable) alerts.push(err.code);
      }
    }
  }
  if (alerts.length) {
    // تنبيه للإدارة مرة في اليوم (best-effort خارج الـ batch — زي ميتا).
    await env.DB.batch(systemAlertStatements(env.DB, {
      dedupeKey: 'paylinks_attention:' + cairoToday(now),
      title: 'لينكات الدفع: فيه لينك محتاج مراجعة (دفع برّا PayPal أو مبلغ مختلف أو مشكلة في الربط) — افتح صفحة الأسرة أو إعدادات PayPal',
      actor: tx.actor, now,
    })).catch(() => console.error('paylinks alert failed'));
  }
  return { cursor: null, done: rows.length < POLL_BATCH, processed: rows.length };
}

// ===== كل ٥ دقايق: لو فيه لينكات مستنية فحص أو إلغاء ← job (واحد بس في نفس الوقت) =====
export const paylinkKick: PeriodicHook = async ({ env, tx, now }) => {
  // DEF-4 أولًا: المهلة لازم تشتغل حتى لو ربط PayPal مش متظبط، وإلا الفاتورة بتتحبس للأبد.
  await giveUpStuckCancels(env, tx, now);
  const s = await readConnection(env.DB);
  if (!s?.secret_ciphertext) return;
  const due = await env.DB.prepare("SELECT 1 FROM payment_links WHERE deleted_at IS NULL AND ((status = 'open' AND (next_check_at IS NULL OR next_check_at <= ?1)) OR status = 'cancelling') LIMIT 1").bind(now.toISOString()).first();
  if (!due) return;
  const active = await env.DB.prepare("SELECT 1 FROM jobs WHERE type IN (?1, ?2) AND status IN ('queued', 'running') AND deleted_at IS NULL LIMIT 1").bind(PAYLINK_POLL_JOB, PAYLINK_CANCEL_JOB).first();
  if (active) return;
  tx.enqueueJob(PAYLINK_POLL_JOB, {});
};

// ===== الأحداث =====
/** أتمتة (إعداد): فاتورة USD اتصدرت ← لينك دفع تلقائي. */
export const onInvoiceIssued: EventHandler<'invoice.issued'> = async (e, { env, tx, now }) => {
  if ((await readConfig(env.DB, 'integrations.paylink_auto_on_invoice')) !== 1) return;
  const s = await readConnection(env.DB);
  if (!s?.enabled || !s.secret_ciphertext) return;
  const i = await payableInvoice(env.DB, e.payload.invoiceId);
  if (!i) return;
  const live = await env.DB.prepare("SELECT 1 FROM payment_links WHERE invoice_id = ?1 AND status IN ('creating', 'open', 'cancelling')").bind(i.id).first();
  if (live) return;
  if (!(await env.DB.prepare(LIVE_FAMILY_SQL).bind(i.family_id).first())) return;
  insertLink(tx, i, s.mode, now);
};

/** دمج: اللينكات بتتنقل للكارت النهائي. */
export const onFamilyMerged: EventHandler<'family.merged'> = async (e, { env, tx, now }) => {
  const S = e.payload.sourceFamilyId;
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM payment_links WHERE family_id = ?1').bind(S).first<{ n: number }>();
  if (!n?.n) return;
  const path = await mergePath(env.DB, S);
  const final = path[path.length - 1]!;
  if (final === S) return;
  tx.assert(CANONICAL_FAMILY_SQL, [final]);
  tx.run('UPDATE payment_links SET family_id = ?2, updated_at = ?3 WHERE family_id = ?1', [S, final, now.toISOString()],
    { entity: 'payment_links', entityId: final, action: 'merge', after: { source_family_id: S, rows: n.n } });
};

/** إخفاء الهوية: مفيش عمود شخصي هنا، بس أي لينك شغال بيتلغي عند PayPal (والجاي يتعمل ميتعملش). */
export const onFamilyAnonymized: EventHandler<'family.anonymized'> = async (e, { env, tx, now }) => {
  const ids = [e.payload.familyId, ...(await env.DB.prepare(`SELECT id FROM families WHERE id IN ${FAMILY_AND_MERGED_SQL}`).bind(e.payload.familyId).all<{ id: string }>()).results.map((r) => r.id)];
  const list = JSON.stringify([...new Set(ids)]), at = now.toISOString();
  const q = await env.DB.prepare("SELECT COUNT(*) AS n FROM payment_links WHERE status IN ('creating', 'open') AND family_id IN (SELECT value FROM json_each(?1))").bind(list).first<{ n: number }>();
  if (!q?.n) return;
  tx.run("UPDATE payment_links SET status = CASE status WHEN 'open' THEN 'cancelling' ELSE 'failed' END, error = 'family_anonymized', closed_at = CASE status WHEN 'creating' THEN ?2 ELSE closed_at END, next_check_at = NULL, updated_at = ?2 WHERE status IN ('creating', 'open') AND family_id IN (SELECT value FROM json_each(?1))",
    [list, at], { entity: 'payment_links', entityId: e.payload.familyId, action: 'anonymize', after: { rows: q.n } });
};
