// E-1/E-5 (جرد رسائل الخطأ، QA 5 ديسمبر): تحقق شاشة المستخدمين كان بيرمي رسالة إنجليزية بدون سبب ولا اسم خانة،
// فالواجهة تعرض «فيه بيانات ناقصة» من غير ما تعلّم الخانة. البيانات وهمية.
import { env } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import { REASON_TEXT } from '../src/shared/reason-text';
import { loginFull, PW, resetAuth, seedUser, send } from './support/auth-harness';

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM password_reset_codes').run();
  await resetAuth();
});

const owner = async () => {
  const o = await seedUser('owner', { totp: true });
  return { id: o.id, cookie: await loginFull(o) };
};
const user = (over: Record<string, unknown> = {}) => ({ name: 'Fake User', username: 'fake.user', email: 'fake.user@example.test', role: 'sales', password: PW, ...over });

it('اسم مستخدم مكرر ← 409 duplicate_record مع اسم الخانة', async () => {
  const me = await owner();
  expect((await send('POST', '/users', { cookie: me.cookie, body: user() })).status).toBe(201);
  const dup = await send('POST', '/users', { cookie: me.cookie, body: user({ email: 'other@example.test' }) });
  expect(dup.status).toBe(409);
  expect(dup.json.error).toMatchObject({ code: 'conflict', reason: 'duplicate_record', field: 'username', message: REASON_TEXT.duplicate_record });
});

it('إيميل بصيغة غلط ← 400 field_invalid_format على خانة email', async () => {
  const me = await owner();
  const r = await send('POST', '/users', { cookie: me.cookie, body: user({ email: 'not-an-email' }) });
  expect(r.status).toBe(400);
  expect(r.json.error).toMatchObject({ code: 'validation', reason: 'field_invalid_format', field: 'email', message: REASON_TEXT.field_invalid_format });
});

it('إيميل مستخدم قبل كده ← 409 duplicate_record على خانة email', async () => {
  const me = await owner();
  expect((await send('POST', '/users', { cookie: me.cookie, body: user() })).status).toBe(201);
  const dup = await send('POST', '/users', { cookie: me.cookie, body: user({ username: 'fake.two' }) });
  expect(dup.status).toBe(409);
  expect(dup.json.error).toMatchObject({ reason: 'duplicate_record', field: 'email' });
});

it('مينفعش تغيّر دورك أو توقف حسابك بنفسك ← not_permitted', async () => {
  const me = await owner();
  const list = await send('GET', '/users', { cookie: me.cookie });
  const mine = (list.json.users as { id: string; updated_at: string }[]).find(u => u.id === me.id)!;
  const r = await send('PATCH', `/users/${me.id}`, { cookie: me.cookie, body: { expected_updated_at: mine.updated_at, role: 'admin' } });
  expect(r.status).toBe(400);
  expect(r.json.error).toMatchObject({ code: 'validation', reason: 'not_permitted', message: REASON_TEXT.not_permitted });
});
