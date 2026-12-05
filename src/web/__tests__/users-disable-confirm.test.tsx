// م111 — نتائج QA: تأكيد تعطيل بالاسم + قفل زر الإضافة ضد الضغط المزدوج.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Users } from '../../modules/core/ui/Users';

const setup = () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const user = { id: 'u_fake', name: 'Fake User', username: 'fake_user', role: 'sales', active: true, totp_enabled: false, mfa_required: false, last_login_at: null, updated_at: '2026-01-01T00:00:00.000Z' };
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET' });
    if (String(input) === '/api/users' && (init?.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ users: [user] }), { status: 200 });
    return new Response(JSON.stringify({ user }), { status: 200 });
  }));
  return { host, root, calls };
};

it('تعطيل مستخدم بيسأل تأكيد فيه اسمه، والرفض ميبعتش PATCH', async () => {
  const { host, root, calls } = setup();
  const confirmMock = vi.fn((_msg?: unknown) => false);
  vi.stubGlobal('confirm', confirmMock);
  try {
    await act(async () => root.render(<Users meId="u_owner_fake" />));
    const toggle = () => Array.from(host.querySelectorAll<HTMLButtonElement>('tbody button')).find((b) => b.textContent === 'إيقاف')!;
    await act(async () => toggle().click());
    expect(confirmMock).toHaveBeenCalledOnce();
    expect(String(confirmMock.mock.calls[0][0])).toContain('Fake User');
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});

it('زر الإضافة بيتقفل أثناء الإرسال — ضغطة مزدوجة = طلب واحد', async () => {
  const { host, root, calls } = setup();
  try {
    await act(async () => root.render(<Users meId="u_owner_fake" />));
    const form = host.querySelector('form')!;
    const name = form.querySelector<HTMLInputElement>('input[aria-label="الاسم"]')!;
    const username = form.querySelector<HTMLInputElement>('input[aria-label="اسم المستخدم"]')!;
    const password = form.querySelector<HTMLInputElement>('input[type="password"]')!;
    const email = form.querySelector<HTMLInputElement>('input[aria-label="الإيميل"]')!;
    await act(async () => {
      for (const [el, v] of [[name, 'Fake Two'], [username, 'fake_two'], [email, 'fake_two@example.test'], [password, 'password-12345']] as const) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await act(async () => { form.requestSubmit(); });
    expect(calls.filter((c) => c.method === 'POST' && c.url === '/api/users')).toHaveLength(1);
    expect(submit.disabled).toBe(false); // اتفتح بعد ما الطلب خلص
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});

it('ضغطتين متزامنتين في نفس اللحظة = طلب إنشاء واحد بس (قفل الـ ref، نتيجة QA على 02k)', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const user = { id: 'u_fake', name: 'Fake User', username: 'fake_user', role: 'sales', active: true, totp_enabled: false, mfa_required: false, last_login_at: null, updated_at: '2026-01-01T00:00:00.000Z' };
  let posts = 0;
  let release!: (r: Response) => void;
  const pending = new Promise<Response>((resolve) => { release = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === '/api/users' && (init?.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ users: [user] }), { status: 200 });
    if (String(input) === '/api/users' && init?.method === 'POST') { posts++; return pending; }
    return new Response(JSON.stringify({ user }), { status: 200 });
  }));
  try {
    await act(async () => root.render(<Users meId="u_owner_fake" />));
    const form = host.querySelector('form')!;
    for (const [sel, v] of [['input[aria-label="الاسم"]', 'Fake Two'], ['input[aria-label="اسم المستخدم"]', 'fake_two'], ['input[aria-label="الإيميل"]', 'fake_two@example.test'], ['input[type="password"]', 'password-12345']] as const) {
      const el = form.querySelector<HTMLInputElement>(sel)!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    // ضغطتين في نفس الـ tick قبل ما الـ fetch يرد — القفل لازم يمنع التانية.
    form.requestSubmit();
    form.requestSubmit();
    expect(posts).toBe(1);
    await act(async () => { release(new Response(JSON.stringify({ user }), { status: 201 })); });
    expect(posts).toBe(1);
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
