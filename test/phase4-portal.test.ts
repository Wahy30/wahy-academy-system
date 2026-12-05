// معيار تمام المرحلة ٤ (بوابة ولي الأمر): مقفولة افتراضيًا (لحد المراجعة القانونية)، الدخول بلينك لمرة واحدة على إيميل الكارت،
// الرد على «ابعتلي لينك» مبيكشفش إذا الإيميل مسجل، والصفحة قراءة بس من غير أرقام تليفون. كل البيانات وهمية. مفيش شبكة.
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runOutbox } from '../src/worker/outbox';
import { runJobs } from '../src/worker/jobs';
import { b64url, sha256Hex } from '../src/shared/crypto';
import { ulid } from '../src/shared/ulid';
import { setGmailFetcher } from '../src/modules/email/connection';
import { PORTAL_COOKIE } from '../src/modules/portal/service';
import { signLink } from '../src/worker/signed-links';
import { createCard, frt, n, req as baseReq, resetFamilies } from './support/families-harness';
import { call, ORIGIN } from './support/harness';
import type { Env } from '../src/worker/env';
import type { Role } from '../src/contracts/types';

const key = b64url(new Uint8Array(32).fill(81));
const local: Env = { ...env, APP_ENV: 'local', INTEGRATION_ENC_KEY: key };
const req = (method: string, path: string, role: Role | null, body?: unknown) => baseReq(method, path, role, body, local);
const mails: string[] = [];
let seq = 900;

async function google(url: string, init: RequestInit): Promise<Response> {
  const j = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
  if (url.includes('oauth2.googleapis.com/token')) {
    const p = new URLSearchParams(String(init.body));
    return j(p.get('grant_type') === 'authorization_code' ? { refresh_token: 'fake-refresh', scope: 'https://www.googleapis.com/auth/gmail.send' } : { access_token: 'fake-access' });
  }
  const raw = JSON.parse(String(init.body)).raw as string;
  const mime = new TextDecoder().decode(Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0)));
  mails.push(new TextDecoder().decode(Uint8Array.from(atob(mime.split('\r\n\r\n')[1]!.replace(/\r\n/g, '')), (ch) => ch.charCodeAt(0))));
  return j({ id: 'm' + mails.length });
}
const settle = async () => { for (let i = 0; i < 3; i++) { await runOutbox(local, frt, new Date()); await runJobs(local, frt, new Date(), 20); } };
async function enable(on: boolean) {
  await env.DB.prepare("DELETE FROM settings WHERE key = 'integrations.parent_portal_enabled'").run();
  if (on) await env.DB.prepare("INSERT INTO settings(id,key,value_json,created_at,updated_at) VALUES(?1,'integrations.parent_portal_enabled','1',?2,?2)").bind(ulid(), new Date().toISOString()).run();
}
async function linkGmail() {
  await req('POST', '/email/connection/client', 'owner', { client_id: '123456789-abcdefghijklmnop.apps.googleusercontent.com', client_secret: 'FAKE-secret-123456', from_address: 'academy@example.test' });
  const start = await req('POST', '/email/connection/start', 'owner', { redirect_uri: ORIGIN + '/' });
  await req('POST', '/email/connection/finish', 'owner', { code: 'fake-auth-code-1234', state: new URL(start.json.url).searchParams.get('state') });
  await settle();
}
const portal = async (method: string, path: string, body?: unknown, cookie?: string) => {
  const res = await call(frt, method, '/api' + path, { body, envOverride: local, headers: cookie ? { cookie } : {} });
  return { status: res.status, json: (await res.json().catch(() => null)) as any, setCookie: res.headers.get('set-cookie') };
};
async function signIn(email: string) {
  expect((await portal('POST', '/portal/login', { email })).json).toMatchObject({ status: 'sent', retry_after_seconds: 120 });
  await settle();
  // مراجعة 4 Dec 2026: الروابط الجديدة بتطلع في الـfragment (#t=) عشان ما تتسجلش في سجلات الـCDN؛ ?t= مقبول للروابط القديمة بس.
  const t = /\/portal#t=([A-Za-z0-9._-]+)/.exec(mails.at(-1) ?? '')?.[1];
  expect(t).toBeTruthy();
  return t!;
}

beforeAll(resetFamilies);
beforeEach(async () => {
  mails.length = 0;
  await env.DB.batch(['gmail_credentials', 'jobs', 'event_handlers_done', 'events'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  // عدّاد محاولات الفتح بقى بيعد كل محاولة (مراجعة 4 Dec 2026) — بنصفّره بين التستات عشان كل تست يبدأ نضيف.
  await env.DB.prepare('DELETE FROM login_attempts').run();
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('network forbidden'));
  setGmailFetcher(google);
});
afterEach(async () => {
  setGmailFetcher(undefined);
  await enable(false);
  try { expect(globalThis.fetch).not.toHaveBeenCalled(); } finally { vi.restoreAllMocks(); }
});

describe('بوابة ولي الأمر', () => {
  it('مقفولة افتراضيًا', async () => {
    expect((await portal('POST', '/portal/login', { email: 'x@example.test' })).status).toBe(404);
    expect((await portal('GET', '/portal/me')).status).toBe(404);
  });

  it('لينك لمرة واحدة ← جلسة كوكي، والصفحة من غير تليفونات، والإيميل غير المسجل بيرد صريح من غير أي بيانات أسرة', async () => {
    await enable(true); await linkGmail();
    const c = await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'Portal.Parent@example.test', parent_name: 'Amina Fake' });
    const at = new Date().toISOString();
    await env.DB.prepare("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at) VALUES(?1,?2,'2026-12-01','2027-01-01','2026-12-05','USD',9000,0,9000,'open',?3,?3)").bind(ulid(), c.family.id, at).run();

    expect((await portal('POST', '/portal/login', { email: 'nobody@example.test' })).json).toEqual({ status: 'unregistered' });
    await settle();
    expect(mails).toHaveLength(0);

    const t = await signIn('portal.parent@example.test');
    const v = await portal('POST', '/portal/verify', { t });
    expect(v.status).toBe(200);
    expect(v.setCookie).toMatch(new RegExp('^' + PORTAL_COOKIE + '=[^;]+; Path=/; Max-Age=\\d+; HttpOnly; Secure; SameSite=Lax$'));
    const cookie = v.setCookie!.split(';')[0]!;
    // مراجعة 4 Dec 2026 (3/3 NO GO): الرابط المستعمل مبيعمّلش جلسة تانية لمجرد إن معاه الرابط.
    expect((await portal('POST', '/portal/verify', { t })).status).toBe(401);

    const me = await portal('GET', '/portal/me', undefined, cookie);
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ parent_first_name: 'Amina', invoices: [{ currency: 'USD', total: 9000, balance: 9000, pay_url: null }] });
    expect(JSON.stringify(me.json)).not.toMatch(/\+1212|phone|email/i);
    expect(await n('SELECT COUNT(*) AS n FROM portal_sessions WHERE family_id = ?1', c.family.id)).toBe(1);
    expect(JSON.stringify(await env.DB.prepare('SELECT * FROM portal_sessions').all())).not.toContain(cookie.split('=')[1]!);

    // الكارت اتقفل (اتمسح أو اتخفى) ← الجلسة مبقتش شغالة
    await env.DB.prepare('UPDATE families SET deleted_at = ?2 WHERE id = ?1').bind(c.family.id, at).run();
    expect((await portal('GET', '/portal/me', undefined, cookie)).status).toBe(401);
  });

  it('منع إغراق الإيميل: لينك واحد كل دقيقتين للأسرة', async () => {
    await enable(true); await linkGmail();
    const c = await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'flood@example.test' });
    for (let i = 0; i < 4; i++) await portal('POST', '/portal/login', { email: 'flood@example.test' });
    expect(await n('SELECT COUNT(*) AS n FROM portal_logins WHERE family_id = ?1', c.family.id)).toBe(1);
  });


  // قرار أحمد ٥:٣٧–٥:٣٨ م: الرد صريح (متسجل / غير مسجل)، فمحدود ومتسجل.
  it('حد المحاولات لكل إيميل ولكل IP + تنبيه في سجل المراجعة، والإعداد بيغيّر الرقم', async () => {
    await enable(true); await linkGmail();
    const c = await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'limit@example.test' });
    // ١٠ محاولات: الأولى بتجهز رابط، والباقي في فترة الانتظار (٢ دقيقة).
    for (let i = 0; i < 10; i++) expect([200, 429]).toContain((await portal('POST', '/portal/login', { email: 'limit@example.test' })).status);
    const blocked = await portal('POST', '/portal/login', { email: 'limit@example.test' });
    expect(blocked.status).toBe(429);
    // QA 4 Dec 2026: retry_after بقى محسوب من أقدم محاولة جوه النافذة (ساعة) مش ٩٠٠ ثابتة.
    expect((blocked.json as { status: string }).status).toBe('limited');
    const retryAfter = Number((blocked.json as { retry_after_seconds: number }).retry_after_seconds);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(3600);
    // مفيش بيانات أسرة في الرد، ومفيش روابط جديدة اتجهزت بعد الحد.
    expect(JSON.stringify(blocked.json)).not.toContain(c.family.id);
    expect(await n('SELECT COUNT(*) AS n FROM portal_logins WHERE family_id = ?1', c.family.id)).toBe(1);
    // المحاولات متسجلة بهاش الإيميل مش نصه.
    const rows = await env.DB.prepare('SELECT email_hash, outcome FROM portal_login_attempts').all<{ email_hash: string; outcome: string }>();
    expect(rows.results.length).toBeGreaterThanOrEqual(11);
    expect(rows.results.every((r) => r.email_hash !== 'limit@example.test')).toBe(true);
    expect(rows.results.some((r) => r.outcome === 'limited')).toBe(true);
    // عنوان واحد بيجرّب إيميلات كتير ← تنبيه واحد في سجل المراجعة.
    for (let i = 0; i < 11; i++) await call(frt, 'POST', '/api/portal/login', { body: { email: 'probe' + i + '@example.test' }, envOverride: local, headers: { 'cf-connecting-ip': '203.0.113.9' } });
    const alert = await env.DB.prepare("SELECT COUNT(*) AS n FROM tasks WHERE dedupe_key LIKE 'portal_login_flood:%'").first<{ n: number }>();
    expect(alert!.n).toBe(1);
    // الإعداد بيغيّر الحد: ٣ بدل ١٠.
    await env.DB.prepare("INSERT INTO settings(id,key,value_json,created_at,updated_at) VALUES('01JPH4SET0000000000000LIM','portal.login_max_per_hour','3',?1,?1)").bind(new Date().toISOString()).run();
    const fresh = await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'fresh@example.test' });
    for (let i = 0; i < 3; i++) await portal('POST', '/portal/login', { email: 'fresh@example.test' });
    const capped = await portal('POST', '/portal/login', { email: 'fresh@example.test' });
    expect(capped.status).toBe(429);
    expect(fresh.family.id).toBeTruthy();
  });

  it('المحاولة المحجوبة مبتطوّلش الحجب، والحجب بينتهي بعد الساعة، وretry_after بيقل مع الوقت', async () => {
    await enable(true); await linkGmail();
    await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'stuck@example.test' });
    // عدّادات الملف ده مشتركة بين التستات، فبنبدأ من صفر عشان الأرقام تبقى محسوبة (وحد الإعداد الافتراضي ١٠).
    await env.DB.prepare('DELETE FROM portal_login_attempts').run();
    await env.DB.prepare("DELETE FROM settings WHERE key = 'portal.login_max_per_hour'").run();
    for (let i = 0; i < 10; i++) await portal('POST', '/portal/login', { email: 'stuck@example.test' });
    // (أ) ٥ محاولات محجوبة كمان: بتتسجل للمراجعة، لكن العدّاد المحسوب بيفضل ١٠.
    for (let i = 0; i < 5; i++) expect((await portal('POST', '/portal/login', { email: 'stuck@example.test' })).status).toBe(429);
    const counted = await n("SELECT COUNT(*) AS n FROM portal_login_attempts WHERE outcome <> 'limited'");
    expect(counted).toBe(10);
    const limitedRows = await n("SELECT COUNT(*) AS n FROM portal_login_attempts WHERE outcome = 'limited'");
    expect(limitedRows).toBeGreaterThanOrEqual(5);
    // (ب) retry_after حقيقي: المحاولات المحسوبة بقت من ٣٠ دقيقة ← الباقي ~١٨٠٠ ثانية.
    // الجدول append-only (مفيش UPDATE)، فبنعيد بناء المحاولات بإدخال صفوف بتاريخ قديم.
    const emailHash = await sha256Hex('stuck@example.test');
    const seed = async (at: string) => {
      await env.DB.prepare('DELETE FROM portal_login_attempts').run();
      const stmts: D1PreparedStatement[] = [];
      for (let i = 0; i < 10; i++) stmts.push(env.DB.prepare('INSERT INTO portal_login_attempts (id,email_hash,ip,outcome,at,created_at,created_by) VALUES(?1,?2,?3,?4,?5,?5,?6)').bind(ulid(), emailHash, 'unknown', 'sent', at, 'portal'));
      await env.DB.batch(stmts);
    };
    await seed(new Date(Date.now() - 30 * 60_000).toISOString());
    const mid = await portal('POST', '/portal/login', { email: 'stuck@example.test' });
    expect(mid.status).toBe(429);
    const midRetry = Number((mid.json as { retry_after_seconds: number }).retry_after_seconds);
    expect(midRetry).toBeGreaterThan(1500);
    expect(midRetry).toBeLessThanOrEqual(1800);
    // (ج) بعد ما النافذة تخلص، الطلب بيرجع يشتغل عادي مش محجوب.
    await seed(new Date(Date.now() - 61 * 60_000).toISOString());
    const after = await portal('POST', '/portal/login', { email: 'stuck@example.test' });
    expect(after.status).toBe(200);
  });

  it('نقرتين في نفس اللحظة على نفس الرابط = جلسة واحدة بس', async () => {
    await enable(true); await linkGmail();
    const c = await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'dbl@example.test' });
    const t = await signIn('dbl@example.test');
    const [a, b] = await Promise.all([portal('POST', '/portal/verify', { t }), portal('POST', '/portal/verify', { t })]);
    // واحدة بس 200؛ التانية بتترفض (401 أو 409 من tx.expect) — مش بتعمل جلسة.
    expect([a.status, b.status].filter((x) => x === 200).length).toBe(1);
    expect([a.status, b.status].filter((x) => x !== 200).every((x) => x === 401 || x === 409)).toBe(true);
    expect(await n('SELECT COUNT(*) AS n FROM portal_sessions WHERE family_id = ?1', c.family.id)).toBe(1);
  });

  it('متصفح تاني بنفس الرابط بيترفض، وبعد الخروج الرابط مبيشتغلش', async () => {
    await enable(true); await linkGmail();
    const c = await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'other@example.test' });
    const t = await signIn('other@example.test');
    const first = await portal('POST', '/portal/verify', { t });
    expect(first.status).toBe(200);
    const cookie = first.setCookie!.split(';')[0]!;
    const other = await portal('POST', '/portal/verify', { t });
    expect(other.status).toBe(401); // متصفح تاني: مفيش كوكي
    // QA 4 Dec 2026: السبب بيتقال صريح («اتفتح قبل كده») بدل «الرابط منتهي» لكل فشل.
    expect(other.json.error).toMatchObject({ code: 'unauthorized', reason: 'link_used' });
    expect((await portal('POST', '/portal/logout', {}, cookie)).status).toBe(200);
    expect((await portal('GET', '/portal/me', undefined, cookie)).status).toBe(401);
    expect((await portal('POST', '/portal/verify', { t })).status).toBe(401); // بعد الخروج كمان
    expect(await n('SELECT COUNT(*) AS n FROM portal_sessions WHERE family_id = ?1', c.family.id)).toBe(1);
  });

  // QA 4 Dec 2026: رابط أقدم بيتقفل لما ينزل أحدث، ورسالته «اتبعتلك رابط أحدث» مش «اتفتح قبل كده».
  it('an older link superseded by a newer one answers with its own reason', async () => {
    await enable(true); await linkGmail();
    const c = await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'superseded@example.test' });
    const oldToken = await signIn('superseded@example.test');
    const fam = c.family.id;
    // رابط أحدث للأسرة نفسها (زي ما runSendLogin بيعمل: الجديد sent والقديم expired).
    const now = new Date().toISOString();
    const newerId = ulid();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO portal_logins(id,family_id,status,expires_at,sent_at,created_at,created_by,updated_at,portal_auth_version) VALUES(?1,?2,'sent',?3,?4,?4,'portal',?4,0)").bind(newerId, fam, new Date(Date.now() + 18e5).toISOString(), now),
      env.DB.prepare("UPDATE portal_logins SET status='expired', updated_at=?2 WHERE family_id=?1 AND status='sent' AND id<>?3").bind(fam, now, newerId),
    ]);
    const r = await portal('POST', '/portal/verify', { t: oldToken });
    expect(r.status).toBe(401);
    expect(r.json.error).toMatchObject({ code: 'unauthorized', reason: 'link_superseded' });
  });

  it('نفس الرابط بكوكيه بيكمّل جلسة واحدة، وكوكي أسرة تانية مع رابط مستعمل بيترفض', async () => {
    await enable(true); await linkGmail();
    const a = await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'same@example.test' });
    const t = await signIn('same@example.test');
    const first = await portal('POST', '/portal/verify', { t });
    expect(first.status).toBe(200);
    const cookie = first.setCookie!.split(';')[0]!;
    // نفس الرابط + نفس الكوكي: 200 من غير جلسة تانية (الربط بـlogin_id على السيرفر).
    expect((await portal('POST', '/portal/verify', { t }, cookie)).status).toBe(200);
    expect(await n('SELECT COUNT(*) AS n FROM portal_sessions WHERE family_id = ?1', a.family.id)).toBe(1);
    // أسرة تانية بكوكي سارية + نفس الرابط المستعمل: رفض.
    const b = await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'other2@example.test' });
    const tb = await signIn('other2@example.test');
    const other = await portal('POST', '/portal/verify', { t: tb });
    expect(other.status).toBe(200);
    const otherCookie = other.setCookie!.split(';')[0]!;
    expect((await portal('POST', '/portal/verify', { t }, otherCookie)).status).toBe(401);
    expect(await n('SELECT COUNT(*) AS n FROM portal_sessions WHERE family_id = ?1', b.family.id)).toBe(1);
  });

  it('تغيير إيميل الأسرة بيبطل الروابط والجلسات القديمة', async () => {
    await enable(true); await linkGmail();
    const c = await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'before@example.test' });
    const t = await signIn('before@example.test');
    const v = await portal('POST', '/portal/verify', { t });
    expect(v.status).toBe(200);
    const cookie = v.setCookie!.split(';')[0]!;
    // نفس اللي بيعمله معالج تغيير الإيميل: نسخة الدخول بتتزوّد.
    await env.DB.prepare('UPDATE families SET email = ?2, portal_auth_version = portal_auth_version + 1 WHERE id = ?1').bind(c.family.id, 'after@example.test').run();
    expect((await portal('GET', '/portal/me', undefined, cookie)).status).toBe(401);
    expect((await portal('POST', '/portal/verify', { t })).status).toBe(401);
  });

  it('حد محاولات الفتح: التوكنات العشوائية بتعد في العدّاد، والعدّ ذري (٢٠ محاولة من نفس العنوان ← 429)', async () => {
    await enable(true);
    const ip = { 'CF-Connecting-IP': '198.51.100.7' };
    const bad = async (headers: Record<string, string>) => (await call(frt, 'POST', '/api/portal/verify', { body: { t: 'random-token-not-signed' }, envOverride: local, headers })).status;
    // توقيع غلط بيترفض في الـguard نفسه، لكن المحاولة بتتحسب.
    for (let i = 0; i < 20; i++) expect(await bad(ip)).toBe(401);
    expect(await bad(ip)).toBe(429);
    // عنوان تاني مش متأثر، ومسار طلب الرابط مش متأثر كمان.
    expect(await bad({ 'CF-Connecting-IP': '198.51.100.8' })).toBe(401);
    const other = await call(frt, 'POST', '/api/portal/login', { body: { email: 'nobody@example.test' }, envOverride: local, headers: { 'CF-Connecting-IP': '198.51.100.7' } });
    expect(other.status).toBe(200); // مسار الطلب ليه عدّاده
  });

  it('سباق حقيقي على نفس الرابط: جلسة واحدة بس ومفيش جلسة يتيمة', async () => {
    await enable(true); await linkGmail();
    const c = await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'race@example.test' });
    const t = await signIn('race@example.test');
    const results = await Promise.all([1, 2, 3].map(() => portal('POST', '/portal/verify', { t })));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((x) => x === 200).length).toBe(1);
    expect(statuses.filter((x) => x !== 200).every((x) => x === 401 || x === 409)).toBe(true);
    expect(await n('SELECT COUNT(*) AS n FROM portal_sessions WHERE family_id = ?1', c.family.id)).toBe(1);
    expect(await n("SELECT COUNT(*) AS n FROM portal_logins WHERE family_id = ?1 AND status = 'used'", c.family.id)).toBe(1);
  });

  it('توقيع لغرض تاني (إلغاء الاشتراك) مبيفتحش بوابة', async () => {
    await enable(true); await linkGmail();
    const c = await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'purpose@example.test' });
    const wrong = (await signLink(local, 'unsubscribe', ulid()))!;
    expect((await portal('POST', '/portal/verify', { t: wrong })).status).toBe(401);
    expect(await n('SELECT COUNT(*) AS n FROM portal_sessions WHERE family_id = ?1', c.family.id)).toBe(0);
  });

  it('الخروج بيلغي الجلسة', async () => {
    await enable(true); await linkGmail();
    await createCard('+1212555' + String(++seq).padStart(4, '0'), { email: 'out@example.test' });
    const v = await portal('POST', '/portal/verify', { t: await signIn('out@example.test') });
    const cookie = v.setCookie!.split(';')[0]!;
    expect((await portal('POST', '/portal/logout', {}, cookie)).status).toBe(200);
    expect((await portal('GET', '/portal/me', undefined, cookie)).status).toBe(401);
  });
});
