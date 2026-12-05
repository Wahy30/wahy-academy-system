// مهمة ٢ — الأدوار الستة + شاشة المستخدمين + الأسماء المعروضة بمفاتيح ثابتة.
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { ROLES, STAGE_KEYS } from '../src/contracts/types';
import { STAGE_DEFAULT_LABELS, getLabels } from '../src/modules/core/labels';
import { base32Decode } from '../src/shared/totp';
import { codeFor, loginFull, PW, resetAuth, seedUser, send } from './support/auth-harness';
import { call, testRuntime } from './support/harness';
import { count } from './support/harness';

beforeEach(async () => {
  // password_reset_codes فيها FK على users ← بتمسح قبل resetAuth (بند الاستعادة ١).
  await env.DB.prepare('DELETE FROM password_reset_codes').run();
  await resetAuth();
});

const ownerCookie = async () => {
  const o = await seedUser('owner', { totp: true });
  return { owner: o, cookie: await loginFull(o) };
};

describe('الأدوار الستة وشاشة المستخدمين (المالك بس)', () => {
  it('المالك بيعمل مستخدم لكل دور من الستة، وكل واحد يدخل بدوره', async () => {
    const { cookie } = await ownerCookie();
    for (const role of ROLES) {
      const r = await send('POST', '/users', { cookie, body: { name: `Fake ${role}`, username: `fake.${role}`, email: `fake.${role}@example.test`, role, password: PW } });
      expect(r.status).toBe(201);
      expect(r.json.user).toMatchObject({ role, active: true, totp_enabled: false, mfa_required: role === 'owner' || role === 'admin' || role === 'accountant' });
      expect(r.json.user.password_hash).toBeUndefined();
    }
    const list = await send('GET', '/users', { cookie });
    expect(list.json.users.map((u: { role: string }) => u.role).sort()).toEqual([...ROLES, 'owner'].sort());
    expect(JSON.stringify(list.json)).not.toMatch(/pbkdf2|v1\./);

    // المالك والإدارة الجداد ← لازم يفعلوا 2FA · الباقي يدخل على طول
    for (const role of ROLES) {
      const r = await send('POST', '/auth/login', { body: { username: `fake.${role}`, password: PW }, ip: `10.0.0.${ROLES.indexOf(role) + 1}` });
      expect(r.json.next).toBe(role === 'owner' || role === 'admin' || role === 'accountant' ? 'enroll' : 'done');
    }
  });

  it('غير المالك ممنوع من شاشة المستخدمين (حتى الإدارة)', async () => {
    for (const role of ['admin', 'marketing', 'sales', 'coordinator', 'teacher'] as const) {
      const u = await seedUser(role, { totp: role === 'admin' });
      const c = await loginFull(u, `10.1.0.${ROLES.indexOf(role)}`);
      expect((await send('GET', '/users', { cookie: c })).status).toBe(403);
      expect((await send('POST', '/users', { cookie: c, body: { name: 'x', username: 'xxx', email: 'x@example.test', role: 'owner', password: PW } })).status).toBe(403);
    }
  });

  it('مفيش حذف لآخر مالك، ولا تغيير دورك أو تعطيل نفسك', async () => {
    const { owner, cookie } = await ownerCookie();
    expect((await send('PATCH', `/users/${owner.id}`, { cookie, body: { role: 'admin' } })).status).toBe(400);
    expect((await send('PATCH', `/users/${owner.id}`, { cookie, body: { active: false } })).status).toBe(400);
    const other = await seedUser('owner', { totp: true });
    // تاني مالك يتعطل عادي طالما فيه مالك فعال
    expect((await send('PATCH', `/users/${other.id}`, { cookie, body: { active: false } })).status).toBe(200);
  });

  it('اسم مستخدم مكرر ← 409 نظيف مش 500 (نتيجة QA على 02k)', async () => {
    const { cookie } = await ownerCookie();
    const first = await send('POST', '/users', { cookie, body: { name: 'Fake One', username: 'fake_dup', email: 'fake_dup@example.test', role: 'sales', password: PW } });
    expect(first.status).toBe(201);
    const second = await send('POST', '/users', { cookie, body: { name: 'Fake Two', username: 'fake_dup', email: 'fake_dup2@example.test', role: 'sales', password: PW } });
    expect(second.status).toBe(409);
  });

  it('آخر مالك فعال ميتعطلش ولا يتنزل دوره (سيناريو الـ QA على أكتر من مالك)', async () => {
    // زي ستيجنج: أكتر من مالك — التنزيل مسموح لحد ما يفضل مالك واحد بس.
    const { owner, cookie } = await ownerCookie();
    const b = await seedUser('owner', { totp: true });
    const c = await seedUser('owner', { totp: true });
    expect((await send('PATCH', `/users/${c.id}`, { cookie, body: { active: false } })).status).toBe(200);
    expect((await send('PATCH', `/users/${b.id}`, { cookie, body: { role: 'admin' } })).status).toBe(200);
    // فضل مالك واحد (owner) — ميتعطلش ولا يتنزّل.
    expect((await send('PATCH', `/users/${owner.id}`, { cookie, body: { active: false } })).status).toBe(400);
    expect((await send('PATCH', `/users/${owner.id}`, { cookie, body: { role: 'coordinator' } })).status).toBe(400);
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1 AND deleted_at IS NULL").first<{ n: number }>())!.n;
    expect(n).toBe(1);
  });

  it('تعطيل أو تغيير الدور بيقفل جلسات المستخدم فورًا', async () => {
    const { cookie } = await ownerCookie();
    const s = await seedUser('sales');
    const sc = await loginFull(s, '10.2.0.1');
    expect((await send('GET', '/auth/me', { cookie: sc })).status).toBe(200);
    expect((await send('PATCH', `/users/${s.id}`, { cookie, body: { role: 'marketing' } })).status).toBe(200);
    expect((await send('GET', '/auth/me', { cookie: sc })).status).toBe(401);
    const sc2 = await loginFull(s, '10.2.0.2');
    expect((await send('PATCH', `/users/${s.id}`, { cookie, body: { active: false } })).status).toBe(200);
    expect((await send('GET', '/auth/me', { cookie: sc2 })).status).toBe(401);
    expect((await send('POST', '/auth/login', { body: { username: s.username, password: PW }, ip: '10.2.0.3' })).status).toBe(401);
  });

  it('ترقية لإدارة ← أول دخول بعدها لازم 2FA', async () => {
    const { cookie } = await ownerCookie();
    const s = await seedUser('coordinator');
    await send('PATCH', `/users/${s.id}`, { cookie, body: { role: 'admin' } });
    expect((await send('POST', '/auth/login', { body: { username: s.username, password: PW }, ip: '10.3.0.1' })).json.next).toBe('enroll');
  });

  it('إعادة ضبط 2FA (موبايل ضاع) ← تفعيل جديد إجباري', async () => {
    const { cookie } = await ownerCookie();
    const a = await seedUser('admin', { totp: true });
    expect((await send('POST', `/users/${a.id}/2fa/reset`, { cookie })).status).toBe(200);
    const r = await send('POST', '/auth/login', { body: { username: a.username, password: PW }, ip: '10.4.0.1' });
    expect(r.json.next).toBe('enroll');
    const st = await send('POST', '/auth/2fa/enroll', { cookie: r.cookie, ip: '10.4.0.1' });
    expect((await send('POST', '/auth/2fa/enroll/confirm', { cookie: r.cookie, body: { code: await codeFor(base32Decode(st.json.secret)) }, ip: '10.4.0.1' })).status).toBe(200);
  });

  it('كود استعادة من المالك، المستخدم بيختار كلمة سره عند الاسترداد، وتغييرها من «حسابي» بالقديمة', async () => {
    const { cookie } = await ownerCookie();
    const s = await seedUser('teacher');
    // بند الاستعادة ١: الإدارة مبتحطش كلمة سر — بتصدر كود والمستخدم يختار كلمة سره عند الاسترداد.
    const issued = await send('POST', `/users/${s.id}/password-reset-code`, { cookie, body: {} });
    expect(issued.status).toBe(200);
    expect((await send('POST', '/auth/password-reset/redeem', { body: { username: s.username, code: issued.json.code, password: 'short' }, ip: '10.5.0.9' })).status).toBe(400);
    expect((await send('POST', '/auth/password-reset/redeem', { body: { username: s.username, code: issued.json.code, password: 'Temp-Fake-Pass-1' }, ip: '10.5.0.9' })).status).toBe(200);
    const r = await send('POST', '/auth/login', { body: { username: s.username, password: 'Temp-Fake-Pass-1' }, ip: '10.5.0.1' });
    expect(r.status).toBe(200);
    expect((await send('POST', '/auth/password', { cookie: r.cookie, body: { current: 'wrong-one-xx', next: 'New-Fake-Pass-22' } })).status).toBe(400);
    expect((await send('POST', '/auth/password', { cookie: r.cookie, body: { current: 'Temp-Fake-Pass-1', next: 'New-Fake-Pass-22' } })).status).toBe(200);
    expect((await send('GET', '/auth/me', { cookie: r.cookie })).status).toBe(200); // الجلسة الحالية فضلت
  });

  it('كل كتابة على المستخدمين متسجلة في audit', async () => {
    const { cookie } = await ownerCookie();
    const r = await send('POST', '/users', { cookie, body: { name: 'Fake', username: 'fake.audit', email: 'fake.audit@example.test', role: 'sales', password: PW } });
    await send('PATCH', `/users/${r.json.user.id}`, { cookie, body: { name: 'Fake 2' } });
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'users' AND entity_id = ?1 AND action IN ('create', 'update')", r.json.user.id)).toBe(2);
  });
});

describe('الأسماء المعروضة — المفتاح ثابت والاسم من الإعدادات', () => {
  it('الافتراضي = CLAUDE.md §٧ بترتيب المفاتيح', async () => {
    const u = await seedUser('teacher');
    const r = await send('GET', '/settings/labels/stages', { cookie: await loginFull(u) });
    expect(r.status).toBe(200);
    expect(r.json.labels.map((l: { key: string }) => l.key)).toEqual([...STAGE_KEYS]);
    expect(r.json.labels.find((l: { key: string }) => l.key === 'paid').label).toBe('مدفوع');
  });

  it('تغيير اسم «مدفوع» مبيغيرش المفتاح ولا بيكسر أي منطق', async () => {
    const a = await seedUser('admin', { totp: true });
    const cookie = await loginFull(a);
    const keysBefore = [...STAGE_KEYS];
    const r = await send('PATCH', '/settings/labels/stages/paid', { cookie, body: { label: 'دفع أول قسط' } });
    expect(r.status).toBe(200);
    expect(r.json.label).toEqual({ key: 'paid', label: 'دفع أول قسط', default_label: 'مدفوع', customized: true });

    // المفاتيح في الكود زي ما هي، والإعداد متخزن بالمفتاح مش بالاسم
    expect([...STAGE_KEYS]).toEqual(keysBefore);
    expect(STAGE_DEFAULT_LABELS.paid).toBe('مدفوع');
    expect(await count("SELECT COUNT(*) AS n FROM settings WHERE key = 'labels.stages.paid'")).toBe(1);

    // اسم مرحلة تانية بقى نفس الاسم القديم ← لسه كل مفتاح لوحده (مفيش lookup بالاسم)
    await send('PATCH', '/settings/labels/stages/qualified', { cookie, body: { label: 'مدفوع' } });
    const labels = await getLabels(env.DB, 'stages');
    expect(labels.filter((l) => l.key === 'paid')).toHaveLength(1);
    expect(labels.find((l) => l.key === 'paid')!.label).toBe('دفع أول قسط');
    expect(labels.find((l) => l.key === 'qualified')!.label).toBe('مدفوع');

    // الاسم مبيتقبلش مكان المفتاح
    expect((await send('PATCH', `/settings/labels/stages/${encodeURIComponent('مدفوع')}`, { cookie, body: { label: 'x' } })).status).toBe(404);
    expect((await send('PATCH', '/settings/labels/stages/brand_new_stage', { cookie, body: { label: 'x' } })).status).toBe(404);
    expect((await send('PATCH', '/settings/labels/nope/paid', { cookie, body: { label: 'x' } })).status).toBe(404);
    expect((await send('PATCH', '/settings/labels/stages/paid', { cookie, body: { label: '   ' } })).status).toBe(400);
    // متسجل في audit (قبل/بعد)
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'settings' AND entity_id = 'labels.stages.paid' AND before_json LIKE '%مدفوع%'")).toBe(1);
  });

  it('التعديل للمالك والإدارة بس (settings.manage)', async () => {
    for (const role of ['marketing', 'sales', 'coordinator', 'teacher'] as const) {
      const u = await seedUser(role);
      const c = await loginFull(u, `10.6.0.${ROLES.indexOf(role)}`);
      expect((await send('PATCH', '/settings/labels/stages/paid', { cookie: c, body: { label: 'x' } })).status).toBe(403);
    }
  });
});

describe('t22 audit: owner-account protections', () => {
  it('a service token with users.manage cannot create or manage owner accounts', async () => {
    const { owner } = await ownerCookie();
    const rt = testRuntime();
    const t = { token: 'users.manage' as const };
    expect((await call(rt, 'POST', '/api/users', { ...t, body: { name: 'Tok Owner', username: 'tok.owner', role: 'owner', password: PW } })).status).toBe(403);
    expect((await call(rt, 'POST', `/api/users/${owner.id}/password-reset-code`, { ...t, body: {} })).status).toBe(403);
    expect((await call(rt, 'POST', `/api/users/${owner.id}/2fa/reset`, { ...t, body: {} })).status).toBe(403);
    expect((await call(rt, 'PATCH', `/api/users/${owner.id}`, { ...t, body: { name: 'Hijacked' } })).status).toBe(403);
    // external audit #3: a token is refused for every target (the old exception for non-owner targets is closed)
    const admin = await seedUser('admin');
    expect((await call(rt, 'POST', `/api/users/${admin.id}/2fa/reset`, { ...t, body: {} })).status).toBe(403);
  });

  it('an in-flight password change cannot overwrite a concurrent reset-code redeem', async () => {
    const u = await seedUser('teacher');
    const cookie = await loginFull(u);
    const { cookie: oc } = await ownerCookie();
    const issued = await send('POST', `/users/${u.id}/password-reset-code`, { cookie: oc, body: {} });
    expect(issued.status).toBe(200);
    const [r1, r2] = await Promise.all([
      send('POST', '/auth/password', { cookie, body: { current: PW, next: 'NewPass123!' } }),
      send('POST', '/auth/password-reset/redeem', { body: { username: u.username, code: issued.json.code, password: 'ResetPass123!' } }),
    ]);
    expect([r1.status, r2.status].filter((x) => x === 200)).toHaveLength(1);
  });
});
