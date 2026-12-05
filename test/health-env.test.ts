import { beforeEach, expect, it } from 'vitest';
import { loginFull, PW, resetAuth, seedUser, send } from './support/auth-harness';

beforeEach(resetAuth);
// QA 4 Dec 2026: env بقى ظاهر في النداء العام كدليل إن البناء staging مش production (اسم البيئة مش سر)،
// واللي بيفضل محمي للمالك/الأدمن هو التشخيص التفصيلي (POST /system/health-check).
const minimal = { ok: true, env: 'staging', build: 'unknown' };
const full = { ok: true, env: 'staging' };
const envOverride = { APP_ENV: 'staging' } as const;

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
it('public health returns ok and env, even with a fictional invalid session', async () => {
  for (const cookie of [null, '__Host-wahy_session=fictional-invalid']) {
    const r = await send('GET', '/health', { cookie, envOverride });
    expect(r.status).toBe(200); expect(r.json).toEqual(minimal);
  }
  expect((await send('POST', '/system/health-check', { envOverride })).status).toBe(401);
});

it.each(['owner', 'admin'] as const)('%s with a full session keeps the environment and protected diagnostics', async role => {
  const u = await seedUser(role, { totp: true }), cookie = await loginFull(u);
  const r = await send('GET', '/health', { cookie, envOverride });
  expect(r.status).toBe(200); expect(r.json).toEqual({ ...full, build: 'unknown' });
  const detail = await send('POST', '/system/health-check', { cookie, envOverride });
  expect(detail.status).toBe(200);
  expect(detail.json).toMatchObject({ ...full, db: { wrote: expect.any(String), read: expect.any(String) }, cron: { every5m: expect.any(Object), daily: expect.any(Object) }, dead_event_count: expect.any(Number) });
  expect(detail.json.db.read).toBe(detail.json.db.wrote);
  expect(detail.json.dead_event_count).toBeGreaterThanOrEqual(0);
  expect((await send('POST', '/auth/logout', { cookie })).status).toBe(200);
  const revoked = await send('GET', '/health', { cookie, envOverride });
  expect(revoked.status).toBe(200); expect(revoked.json).toEqual(minimal);
},120000);

it.each(['sales', 'coordinator', 'marketing', 'teacher'] as const)('%s session sees only the public probe', async role => {
  const cookie = await loginFull(await seedUser(role));
  const r = await send('GET', '/health', { cookie, envOverride });
  expect(r.status).toBe(200); expect(r.json).toEqual(minimal);
  expect((await send('POST', '/system/health-check', { cookie, envOverride })).status).toBe(403);
},120000);

it('an admin awaiting MFA gets the public probe only (no protected diagnostics)', async () => {
  const u = await seedUser('admin', { totp: true });
  const pending = await send('POST', '/auth/login', { body: { username: u.username, password: PW } });
  expect(pending.status).toBe(200); expect(pending.json).toEqual({ next: 'totp' }); expect(pending.cookie).not.toBeNull();
  const r = await send('GET', '/health', { cookie: pending.cookie, envOverride });
  expect(r.status).toBe(200); expect(r.json).toEqual(minimal);
  expect((await send('POST', '/system/health-check', { cookie: pending.cookie, envOverride })).status).toBe(401);
},120000);

// الـ commit sha في /health: عام، نص عادي، وبيتحقق من الشكل (مفيش قيمة عشوائية بتتعرض).
it('health build sha: BUILD_SHA سليم بيظهر، وغير سليم أو غايب بيبقى unknown', async () => {
  const ok = await send('GET', '/health', { cookie: '', envOverride: { BUILD_SHA: 'abc1234def56' } } as never);
    expect(ok.json.build).toBe('abc1234def56');
    const bad = await send('GET', '/health', { cookie: '', envOverride: { BUILD_SHA: 'not a sha; <script>' } } as never);
    expect(bad.json.build).toBe('unknown');
  });
