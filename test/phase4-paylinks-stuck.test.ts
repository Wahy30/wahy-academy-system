// DEF-1..4 (QA): إلغاء لينك الدفع العالق، الإنهاء اليدوي، مهلة الـ24 ساعة، ونص حراسة الإرجاع. بيانات وهمية، PayPal وهمي.
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runOutbox } from '../src/worker/outbox';
import { runJobs } from '../src/worker/jobs';
import { runEvery5m } from '../src/worker/cron';
import { b64url } from '../src/shared/crypto';
import { ulid } from '../src/shared/ulid';
import { setPayPalFetcher, CANCEL_GIVE_UP_HOURS } from '../src/modules/paylinks/service';
import { firstReturnGuard, RETURN_GUARD_MESSAGES } from '../src/modules/billing/finance-invoice';
import { GATEWAY_REQUEST_ACTOR } from '../src/modules/billing/gateway-requests';
import { parseMoney, formatMoney, trustedPayerUrl } from '../src/integrations/paypal';
import { createCard, frt, n, req as baseReq, resetFamilies } from './support/families-harness';
import type { Env } from '../src/worker/env';
import type { Role } from '../src/contracts/types';

const key = b64url(new Uint8Array(32).fill(61));
const local: Env = { ...env, APP_ENV: 'local', INTEGRATION_ENC_KEY: key };
const req = (method: string, path: string, role: Role | null, body?: unknown) => baseReq(method, path, role, body, local);
const calls: { method: string; url: string }[] = [];
let invoiceState: () => Record<string, unknown> = () => ({ status: 'SENT' });
let seq = 700;

function paypal(url: string, init: RequestInit): Response {
  const method = init.method ?? 'GET';
  calls.push({ method, url });
  const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (url.endsWith('/v1/oauth2/token')) return j({ access_token: 'fake-access', expires_in: 3600 });
  if (method === 'POST' && url.endsWith('/v2/invoicing/invoices')) return j({ id: 'INV2-FAKE-0001' }, 201);
  if (url.endsWith('/send')) return j({ href: 'https://www.sandbox.paypal.com/invoice/p/#INV2-FAKE-0001' });
  if (url.endsWith('/cancel')) return new Response(null, { status: 204 });
  if (method === 'GET' && /\/INV2-[A-Z0-9]+$/.test(url)) return j(invoiceState());
  return j({ name: 'RESOURCE_NOT_FOUND' }, 404);
}
const paid = (value = '120.00', txn = 'PAYID-FAKE-1') => () => ({ status: 'PAID', payments: { paid_amount: { currency_code: 'USD', value }, transactions: [{ payment_id: txn }] } });
const later = (min: number) => new Date(Date.now() + min * 60_000);
const settle = async (now = new Date()) => { for (let i = 0; i < 4; i++) { await runOutbox(local, frt, now); await runJobs(local, frt, now, 20); } };
const poll = async (now: Date) => { await runEvery5m(local, frt, now); await settle(now); };

async function familyWithInvoice(amount = 12000, currency = 'USD') {
  const c = await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: `pay${seq}@example.test` });
  const id = ulid(), at = new Date().toISOString();
  await env.DB.prepare("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) VALUES(?1,?2,'2026-12-01','2027-01-01','2026-12-05',?3,?4,0,?4,'open',?5,?5)")
    .bind(id, c.family.id, currency, amount, at).run();
  return { familyId: c.family.id, invoiceId: id };
}
const connect = (over: Record<string, unknown> = {}) => req('POST', '/paylinks/connection', 'owner', { client_id: 'FAKE_client_id_1234567890', secret: 'FAKE_secret_value_1234567890', mode: 'sandbox', enabled: true, ...over });

beforeAll(resetFamilies);
beforeEach(async () => {
  calls.length = 0;
  invoiceState = () => ({ status: 'SENT' });
  await env.DB.batch(['payment_links', 'paypal_credentials', 'jobs', 'event_handlers_done', 'events'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  await env.DB.prepare("DELETE FROM tasks WHERE type_key = 'system_alert'").run();
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('network forbidden'));
  setPayPalFetcher(async (u, i) => paypal(u, i));
});



async function stuckLink(invoiceId: string, familyId: string, ageHours: number, status = 'cancelling') {
  const id = ulid(), at = new Date(Date.now() - ageHours * 3_600_000).toISOString();
  const pid = 'INV2-' + id.slice(-12);
  await env.DB.prepare("INSERT INTO payment_links(id,family_id,invoice_id,provider,mode,amount,currency,status,provider_invoice_id,url,error,expires_at,created_at,created_by,updated_at) VALUES(?1,?2,?3,'paypal','sandbox',12000,'USD',?4,?6,'https://www.sandbox.paypal.com/invoice/p/#'||?6,'cancelled_by_staff','2027-01-31T00:00:00.000Z',?5,'user:u_admin',?5)")
    .bind(id, familyId, invoiceId, status, at, pid).run();
  return id;
}
const row = (id: string) => env.DB.prepare('SELECT status, error FROM payment_links WHERE id = ?1').bind(id).first();
const audit = (id: string, action: string) => env.DB.prepare("SELECT after_json FROM audit_log WHERE entity = 'payment_links' AND entity_id = ?1 AND action = ?2").bind(id, action).all<{ after_json: string }>().then((r) => r.results);


describe('لينك دفع عالق في «بيتلغي»', () => {
  it('إعادة محاولة الإلغاء بتتقبل (202 مش 409) وبتتسجل، والـjob بيكمّلها لـ«اتلغى»', async () => {
    await connect();
    const { invoiceId, familyId } = await familyWithInvoice();
    const id = await stuckLink(invoiceId, familyId, 1);
    const r = await req('POST', `/paylinks/${id}/cancel`, 'admin', {});
    expect(r.status).toBe(202);
    expect((await audit(id, 'cancel_retry')).length).toBe(1);
    await poll(later(1));
    expect(await row(id)).toMatchObject({ status: 'cancelled' });
    expect(calls.some((c) => c.url.endsWith('/cancel'))).toBe(true);
  });
  it('لينك مش مفتوح ولا بيتلغي (اتلغى مثلًا) لسه 409', async () => {
    const { invoiceId, familyId } = await familyWithInvoice();
    const id = await stuckLink(invoiceId, familyId, 1, 'cancelled');
    expect((await req('POST', `/paylinks/${id}/cancel`, 'admin', {})).status).toBe(409);
  });
  it('بعد %s ساعة من غير تأكيد (حتى والربط مش متظبط) بيتقفل «محتاج مراجعة» بتنبيه، والفاتورة بتتفك'.replace('%s', String(CANCEL_GIVE_UP_HOURS)), async () => {
    const { invoiceId, familyId } = await familyWithInvoice();
    const second = await familyWithInvoice();
    await env.DB.prepare("INSERT INTO paypal_credentials(id,client_id_ciphertext,secret_ciphertext,mode,enabled,revision,updated_at) VALUES('paypal','x','x','sandbox',0,'r1',?1)").bind(new Date().toISOString()).run().catch(() => {});
    const fresh = await stuckLink(second.invoiceId, second.familyId, 1), old = await stuckLink(invoiceId, familyId, CANCEL_GIVE_UP_HOURS + 1);
    expect(await firstReturnGuard(env.DB, invoiceId)).toBe(RETURN_GUARD_MESSAGES.paymentLink);
    await poll(new Date());
    expect(await row(old)).toMatchObject({ status: 'external', error: 'cancel_unconfirmed' });
    expect((await row(fresh))).toMatchObject({ status: 'cancelling' });
    expect((await audit(old, 'cancel_unconfirmed')).length).toBe(1);
    expect(await n("SELECT COUNT(*) AS n FROM tasks WHERE type_key = 'system_alert' AND dedupe_key LIKE 'paylinks_attention:%'")).toBe(1);
    expect(await firstReturnGuard(env.DB, second.invoiceId)).toBe(RETURN_GUARD_MESSAGES.paymentLink);
    await env.DB.prepare('DELETE FROM payment_links WHERE id = ?1').bind(fresh).run();
    expect(await firstReturnGuard(env.DB, invoiceId)).toBeNull();
  });
  it('إنهاء يدوي: مالك أو إدارة بسبب مكتوب بس، وعلى لينك بيتلغي بس، وبيتسجل بالسبب', async () => {
    const { invoiceId, familyId } = await familyWithInvoice();
    const id = await stuckLink(invoiceId, familyId, 1);
    expect((await req('POST', `/paylinks/${id}/force-close`, 'sales', { reason: 'سبب كافي' })).status).toBe(403);
    expect((await req('POST', `/paylinks/${id}/force-close`, 'admin', { reason: 'ab' })).status).toBe(400);
    expect((await req('POST', `/paylinks/${id}/force-close`, 'admin', { reason: 'سبب كافي', extra: 1 })).status).toBe(400);
    expect(await row(id)).toMatchObject({ status: 'cancelling' });
    const ok = await req('POST', `/paylinks/${id}/force-close`, 'admin', { reason: 'اتأكدت من PayPal إنه مش شغال' });
    expect(ok.status).toBe(200);
    expect(await row(id)).toMatchObject({ status: 'external', error: 'closed_manually' });
    expect(JSON.parse((await audit(id, 'force_close'))[0]!.after_json)).toMatchObject({ reason: 'اتأكدت من PayPal إنه مش شغال' });
    expect(await firstReturnGuard(env.DB, invoiceId)).toBeNull();
    expect((await req('POST', `/paylinks/${id}/force-close`, 'admin', { reason: 'تاني' })).status).toBe(409);
  });
  it('نص حراسة الإرجاع بيشاور على كارت الأسرة وقسم «روابط الدفع» (مش شاشة الفاتورة)', () => {
    expect(RETURN_GUARD_MESSAGES.paymentLink).toContain('كارت الأسرة');
    expect(RETURN_GUARD_MESSAGES.paymentLink).toContain('روابط الدفع');
    expect(RETURN_GUARD_MESSAGES.paymentLink).not.toContain('من شاشة الفاتورة');
  });
});
