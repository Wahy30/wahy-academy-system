// قرار الإدارة 5 ديسمبر 2026: استثناء تحقق بخطوتين لحساب فحص المحاسب qa_acct1 على الستيدج بس — مربوط بالاسم والبيئة، ومش بيلغي القاعدة لحساب تاني.
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { PW, resetAuth, seedUser, send } from './support/auth-harness';

beforeEach(resetAuth);

async function seedAccountant(username: string) {
  const u = await seedUser('coordinator', { username });
  await env.DB.prepare("UPDATE users SET role_key = 'accountant' WHERE id = ?1").bind(u.id).run();
  return u;
}

describe('استثناء التحقق بخطوتين لحساب فحص المحاسب (ستيدج فقط)', () => {
  it('qa_acct1 على الستيدج بيدخل على طول من غير كود', async () => {
    const u = await seedAccountant('qa_acct1');
    const r = await send('POST', '/auth/login', { body: { username: u.username, password: PW }, envOverride: { APP_ENV: 'staging' } });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ next: 'done' });
    const me = await send('GET', '/auth/me', { cookie: r.cookie, envOverride: { APP_ENV: 'staging' } });
    expect(me.status).toBe(200);
    expect(me.json.user).toMatchObject({ username: 'qa_acct1', role: 'accountant' });
  });

  it('نفس الحساب على الإنتاج لازم يظبط تحقق بخطوتين الأول', async () => {
    const u = await seedAccountant('qa_acct1');
    const r = await send('POST', '/auth/login', { body: { username: u.username, password: PW }, envOverride: { APP_ENV: 'production' } });
    expect(r.json).toEqual({ next: 'enroll' });
  });

  it('محاسب تاني على الستيدج بيتطلب منه التحقق — الاستثناء بالاسم مش بالدور', async () => {
    const u = await seedAccountant('qa_acct2');
    const r = await send('POST', '/auth/login', { body: { username: u.username, password: PW }, envOverride: { APP_ENV: 'staging' } });
    expect(r.json).toEqual({ next: 'enroll' });
  });
});
