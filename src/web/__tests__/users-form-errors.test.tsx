// QA 4 Dec 2026: خطأ فورم المستخدم الجديد لازم يظهر أحمر تحت الخانة نفسها، والخانات تفضل مليانة.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Users } from '../../modules/core/ui/Users';
import { response, stamp } from '../../modules/subscriptions/ui/__tests__/fixtures';

const user = { id: 'fictional-owner', name: 'مالك تجريبي', username: 'fake_owner', role: 'owner', active: true, totp_enabled: true, mfa_required: false, last_login_at: null, updated_at: stamp };

const setValue = (el: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

async function mount(posts: string[]) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/users' && (init?.method ?? 'GET') === 'GET') return response({ users: [user] });
    posts.push(String(init?.body ?? ''));
    return response({ error: { code: 'conflict', message: 'username already taken' } }, 409);
  }));
  await act(async () => root.render(<Users meId="fictional-owner" />));
  return { host, root };
}

it('a rejected new user shows a red inline error under the field and keeps every typed value', async () => {
  const posts: string[] = [];
  const { host, root } = await mount(posts);
  try {
    const inputs = Array.from(host.querySelectorAll<HTMLInputElement>('form input'));
    const byLabel = (l: string) => inputs.find((i) => i.getAttribute('aria-label') === l)!;
    await act(async () => {
      setValue(byLabel('الاسم'), 'موظف تجريبي');
      setValue(byLabel('اسم المستخدم'), 'fake_user');
      setValue(byLabel('الإيميل'), 'fake@example.test');
      setValue(byLabel('كلمة سر مؤقتة'), 'fictional-password-1');
    });
    await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(posts).toHaveLength(1); // راح للخادم فعلًا
    const alert = host.querySelector('form [role="alert"]');
    expect(alert, 'inline alert under the field').not.toBeNull();
    expect(alert!.className).toBe('field-error'); // أحمر (class الخطأ)، مش note أزرق
    // الرسالة جنب خانة اسم المستخدم نفسها، مش فوق الجدول.
    const usernameField = byLabel('اسم المستخدم');
    expect(usernameField.getAttribute('aria-invalid')).toBe('true');
    expect(usernameField.closest('label')!.contains(alert!)).toBe(true);
    // القيم اللي كتبها فاضلة.
    expect(byLabel('الاسم').value).toBe('موظف تجريبي');
    expect(byLabel('اسم المستخدم').value).toBe('fake_user');
    expect(byLabel('الإيميل').value).toBe('fake@example.test');
    expect(byLabel('كلمة سر مؤقتة').value).toBe('fictional-password-1');
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});

it('an invalid email is caught before any request, under the email field', async () => {
  const posts: string[] = [];
  const { host, root } = await mount(posts);
  try {
    const inputs = Array.from(host.querySelectorAll<HTMLInputElement>('form input'));
    const byLabel = (l: string) => inputs.find((i) => i.getAttribute('aria-label') === l)!;
    await act(async () => {
      setValue(byLabel('الاسم'), 'موظف تجريبي');
      setValue(byLabel('اسم المستخدم'), 'fake_user');
      setValue(byLabel('الإيميل'), 'abc');
      setValue(byLabel('كلمة سر مؤقتة'), 'fictional-password-1');
    });
    await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(posts).toHaveLength(0); // مفيش رحلة للخادم
    const alert = host.querySelector('form [role="alert"]')!;
    expect(alert.textContent).toContain('name@example.com');
    expect(byLabel('الإيميل').closest('label')!.contains(alert)).toBe(true);
    expect(byLabel('الإيميل').value).toBe('abc');
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
