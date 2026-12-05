// مراجعة PR #2 نقطة ٥: routes عامة بكتابة (login، 2FA، webhooks) = public_guarded + guard إجباري ليه تنفيذ فعلي متسجل.
// هنا guards تجريبية بس: core الحقيقية (مهمة ٢) بتتسجل من غير guards بتاعتها عشان authLike تحط بدالها.
// الـ rate limit الحقيقي متغطي في test/auth.test.ts.
import { beforeEach, describe, expect, it } from 'vitest';
import type { ModuleImpl } from '../src/contracts/module';
import { ApiError } from '../src/contracts/api';
import { buildRuntime, RegistrationError } from '../src/worker/registry';
import { MODULES } from '../src/worker/modules';
import { call, count, demo, listener, resetTables } from './support/harness';

const ok = async () => new Response('ok');
/** الوحدات الحقيقية من غير تنفيذ الـ guards بتاعها. */
const BASE: ModuleImpl[] = MODULES.map((m) => ({ ...m, guards: {} }));

const authLike: ModuleImpl = {
  def: {
    name: 'authLike',
    routes: [
      { method: 'POST', path: '/t/login', handler: 'login', permission: 'public_guarded', guard: 'login_rate_limit' },
      { method: 'POST', path: '/t/webhook', handler: 'hook', permission: 'public_guarded', guard: 'webhook_signature' },
    ],
    tables: [],
    emits: [],
    handles: {},
  },
  api: {
    login: async (c) => c.json({ ok: true, auth: c.var.auth }),
    hook: async (c) => c.json({ ok: true }),
  },
  guards: {
    // guards تجريبية: بترمي ApiError عشان ترفض.
    async login_rate_limit(c) {
      if (c.req.header('x-test-block')) throw new ApiError('rate_limited', 'too many attempts');
    },
    // stub for the real core route POST /auth/logout (logout-3); real guard tested in auth-logout-mfa.test.ts
    async logout_session() {},
    // stubs for the phase 4 routes (/email/unsubscribe, /portal/*); real guards tested in phase4-email/phase4-portal.test.ts
    async signed_link() {},
    // مراجعة 4 Dec 2026: مسار فتح رابط البوابة بقى ليه guard لوحده (حد المحاولات قبل التوقيع).
    async portal_verify() {},
    async portal_session() {},
    async webhook_signature(c) {
      if (c.req.header('x-test-signature') !== 'valid') throw new ApiError('unauthorized', 'bad signature');
    },
  },
};

const mod = (over: Partial<ModuleImpl['def']>, extra: Partial<ModuleImpl> = {}): ModuleImpl => ({
  def: { name: 'x', routes: [], tables: [], emits: [], handles: {}, ...over },
  api: { h: ok },
  ...extra,
});

describe('مراجعة ٥ — التسجيل: public_guarded', () => {
  it('public_guarded من غير guard ← مرفوض', () => {
    expect(() => buildRuntime([mod({ routes: [{ method: 'POST', path: '/x', handler: 'h', permission: 'public_guarded' }] })])).toThrow(/requires a guard/);
  });
  it('guard اسمه مش معروف ← مرفوض', () => {
    expect(() => buildRuntime([mod({ routes: [{ method: 'POST', path: '/x', handler: 'h', permission: 'public_guarded', guard: 'trust_me' as never }] })])).toThrow(/unknown guard/);
  });
  it('guard معروف بس مفيش تنفيذ متسجل ليه ← مرفوض', () => {
    // webhook_signature تنفيذه في وحدة conversations (المرحلة ٢) — من غيرها مفيش تنفيذ.
    expect(() => buildRuntime([mod({ routes: [{ method: 'POST', path: '/x', handler: 'h', permission: 'public_guarded', guard: 'webhook_signature' }] })])).toThrow(/no implementation/);
  });
  it('guard على route عادي ← مرفوض (الـ guard للـ public_guarded بس)', () => {
    expect(() => buildRuntime([mod({ routes: [{ method: 'POST', path: '/x', handler: 'h', permission: 'families.write', guard: 'login_rate_limit' }] })])).toThrow(/only on public_guarded/);
  });
  it('تنفيذين لنفس الـ guard ← مرفوض', () => {
    const g = { guards: { login_rate_limit: async () => {} } };
    expect(() => buildRuntime([mod({ name: 'a' }, g), mod({ name: 'b' }, g)])).toThrow(/already implemented/);
  });
  it('public العادي لسه GET بس', () => {
    expect(() => buildRuntime([mod({ routes: [{ method: 'POST', path: '/x', handler: 'h', permission: 'public' }] })])).toThrow(/public routes must be GET/);
  });
  it('تسجيل صحيح بيعدي', () => {
    expect(() => buildRuntime([...BASE, authLike])).not.toThrow();
  });
});

describe('مراجعة ٥ — التشغيل: الـ guard قبل الـ handler، والـ CSRF على login', () => {
  const rt = buildRuntime([...BASE, demo, listener, authLike]);
  beforeEach(resetTables);

  it('login: من غير دخول بيعدي (auth = null)', async () => {
    const r = await call(rt, 'POST', '/api/t/login', { body: {} });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, auth: null });
  });

  it('login: الـ guard بيرفض قبل الـ handler', async () => {
    const { createApp } = await import('../src/worker/app');
    const { fakeResolver, ORIGIN } = await import('./support/harness');
    const { env, createExecutionContext, waitOnExecutionContext } = await import('cloudflare:test');
    const app = createApp(rt, { resolvePrincipal: fakeResolver });
    const ctx = createExecutionContext();
    const res = await app.fetch(new Request(ORIGIN + '/api/t/login', { method: 'POST', headers: { Origin: ORIGIN, 'x-test-block': '1' } }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: { code: 'rate_limited' } });
  });

  it('login: الـ CSRF لسه شغال (من غير Origin أو من أصل تاني ← 403)', async () => {
    expect((await call(rt, 'POST', '/api/t/login', { body: {}, origin: null })).status).toBe(403);
    expect((await call(rt, 'POST', '/api/t/login', { body: {}, origin: 'https://evil.example' })).status).toBe(403);
  });

  it('webhook: مستثنى من CSRF بس بعد ما التوقيع يتحقق', async () => {
    const { createApp } = await import('../src/worker/app');
    const { fakeResolver, ORIGIN } = await import('./support/harness');
    const { env, createExecutionContext, waitOnExecutionContext } = await import('cloudflare:test');
    const app = createApp(rt, { resolvePrincipal: fakeResolver });
    const send = async (headers: Record<string, string>) => {
      const ctx = createExecutionContext();
      const res = await app.fetch(new Request(ORIGIN + '/api/t/webhook', { method: 'POST', headers }), env, ctx);
      await waitOnExecutionContext(ctx);
      return res.status;
    };
    expect(await send({ 'x-test-signature': 'valid' })).toBe(200); // من غير Origin
    expect(await send({ 'x-test-signature': 'forged' })).toBe(401);
    expect(await send({})).toBe(401);
  });

  it('طلبات الـ public_guarded الناجحة بتتسجل في audit زي أي كتابة', async () => {
    const before = await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'POST /api/t/login'");
    await call(rt, 'POST', '/api/t/login', { body: {} });
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'POST /api/t/login' AND actor = 'user:anonymous'")).toBe(before + 1);
  });
});
