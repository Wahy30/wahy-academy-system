import { env, SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { call, testRuntime } from './support/harness';

describe('scaffold: API ↔ D1 (بعد قفل /api/health في مهمة ١)', () => {
  it('الـ migrations اتطبقت والجداول موجودة', async () => {
    const t = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('settings','events','event_handlers_done','audit_log','jobs','tasks') ORDER BY name",
    ).all<{ name: string }>();
    expect(t.results.map((r) => r.name)).toEqual(['audit_log', 'event_handlers_done', 'events', 'jobs', 'settings', 'tasks']);
  });

  it('GET /api/health عام وقراءة بس — مبيكتبش في D1', async () => {
    const res = await SELF.fetch('https://example.com/api/health');
    expect(res.status).toBe(200);
    // بعد c0c2ddd: الرد فيه build (short sha من --var BUILD_SHA وقت الـ deploy، 'unknown' محليًا).
    // QA 4 Dec 2026: env بقى ظاهر للكل كدليل إن البناء staging مش production (اسم البيئة مش سر).
    const body = await res.json();
    expect(body).toEqual({ ok: true, env: 'local', build: 'unknown' });
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'system.last_health_check'").first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it('POST /api/system/health-check من غير دخول ← 401 (الـ Worker الحقيقي)', async () => {
    const res = await SELF.fetch('https://example.com/api/system/health-check', { method: 'POST', headers: { Origin: 'https://example.com' } });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: 'unauthorized' } });
  });

  it('POST /api/system/health-check (إدارة) بيكتب ويقرا من D1 ومتسجل في audit، ومبيكررش الصف', async () => {
    const rt = testRuntime();
    const res = await call(rt, 'POST', '/api/system/health-check', { role: 'owner' });
    expect(res.status).toBe(200);
    const body = await res.json<{ ok: boolean; db: { wrote: string; read: string } }>();
    expect(body.ok).toBe(true);
    expect(body.db.read).toBe(body.db.wrote);
    await call(rt, 'POST', '/api/system/health-check', { role: 'admin' });
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'system.last_health_check'").first<{ n: number }>();
    expect(n!.n).toBe(1);
    const a = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'settings' AND entity_id = 'system.last_health_check'").first<{ n: number }>();
    expect(a!.n).toBeGreaterThanOrEqual(2);
  });

  it('route مش موجود بيرجع 404', async () => {
    const res = await SELF.fetch('https://example.com/api/nope');
    expect(res.status).toBe(404);
  });
});
