// Audit 25 High 2 / Medium 3 (verified at tip): a failed logout must never LOOK signed out (staff + family),
// and a portal link must never show the previous session's family when verify fails.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { Portal } from '../PublicPages';
import { type Me } from '../api';
import { ROLE_GRANTS } from '../../contracts/permissions';
const fakeMe = (): Me => ({ user: { id: 'fictional-user-a', name: 'موظف تجريبي', username: 'fictional', role: 'owner', totp_enabled: true, mfa_required: false }, permissions: Object.keys(ROLE_GRANTS.owner) });
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const meView = { parent_first_name: 'Amina', timezone: 'America/New_York', children: [], lessons: [], invoices: [], reports: [] };
let host: HTMLDivElement, root: Root;
const render = async (el: React.ReactElement) => { await act(async () => { root.render(el); }); };
const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent === label);
const click = async (label: string) => { const b = button(label); expect(b, 'button ' + label).toBeDefined(); await act(async () => { b!.click(); }); };
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.clear(); localStorage.clear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('staff logout (App)', () => {
  let fetchMock: ReturnType<typeof vi.fn>, logouts: number;
  beforeEach(() => {
    logouts = 0;
    fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/auth/me') return response(fakeMe());
      if (url === '/api/auth/logout') { logouts++; return response({ error: { code: 'internal' } }, 500); }
      if (url === '/api/users') return response({ users: [] });
      if (url === '/api/settings/labels/stages') return response({ labels: [] });
      if (url === '/api/meta/connection') return response({ configured: false, connection_status: 'not_configured', pull_status: 'not configured' });
      return response({ error: { code: 'not_found' } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
  });
  it('failed logout keeps the session on screen and marks it pending', async () => {
    await render(<App />);
    expect(button('تسجيل الخروج')).toBeDefined();
    await click('تسجيل الخروج');
    expect(host.querySelector('h1')?.textContent).not.toBe('سيستم وحي'); // لسه جوه، مش «اتسجل خروجك»
    expect(host.querySelector('[role="alert"]')).not.toBeNull(); // رسالة إن الخروج فشل
    expect(localStorage.getItem('wahy.logoutPending.staff')).not.toBeNull();
    expect(localStorage.getItem('wahy.logoutPending.portal')).toBeNull(); // علامة منفصلة لكل جلسة
  });
  it('stay signed in after a failed retry cancels the marker and reloads the session', async () => {
    localStorage.setItem('wahy.logoutPending.staff', String(Date.now()));
    await render(<App />); // الـ retry بيفشل (500)
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/auth/me')).toBe(false);
    await click('البقاء مسجلًا');
    expect(localStorage.getItem('wahy.logoutPending.staff')).toBeNull(); // النية اتلغت
    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/auth/me')).toBe(true); // الجلسة اتحمّلت من الأول
    expect(button('تسجيل الخروج')).toBeDefined(); // رجع لشاشة السيستم
  });
  it('double click sends one logout request', async () => {
    await render(<App />);
    const b = button('تسجيل الخروج')!;
    await act(async () => { b.click(); b.click(); });
    expect(logouts).toBe(1);
  });
  it('a pending logout is retried before showing data on next load', async () => {
    localStorage.setItem('wahy.logoutPending.staff', String(Date.now()));
    localStorage.setItem('wahy.logoutPending.portal', String(Date.now())); // علامة بوابة معلّقة مبتعملش retry لخروج الموظف
    await render(<App />);
    expect(logouts).toBeGreaterThanOrEqual(1);
    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/auth/me')).toBe(false); // متجيبش بيانات قبل ما الخروج ينجح
  });
});

describe('family portal (PublicPages)', () => {
  let fetchMock: ReturnType<typeof vi.fn>, meCalls: number, verifyStatus: number, logoutStatus: number, meStatus: number;
  beforeEach(() => {
    localStorage.setItem('wahy_portal_lang', 'ar'); // these flows assert the Arabic strings; English is the default and is covered in portal-arabic.test.tsx
    meCalls = 0; verifyStatus = 200; logoutStatus = 200; meStatus = 200;
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/portal/verify') return response(verifyStatus === 200 ? { ok: true } : { error: { code: 'unauthorized' } }, verifyStatus);
      if (url === '/api/portal/logout') return response({ ok: true }, logoutStatus);
      if (url === '/api/portal/me') { meCalls++; return meStatus === 200 ? response(meView) : response({ error: { code: 'unauthorized' } }, meStatus); }
      if (url === '/api/portal/login') return response({ ok: true });
      return response({ error: { code: 'not_found' } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
  });
  it('failed portal logout keeps the family data with an error, not the sign-in form', async () => {
    window.history.replaceState(null, '', '/portal');
    logoutStatus = 500;
    await render(<Portal />);
    expect(host.textContent).toContain('السلام عليكم يا Amina');
    await click('تسجيل الخروج');
    expect(host.textContent).toContain('السلام عليكم يا Amina'); // متظهرش «سجّلت خروجك»
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(localStorage.getItem('wahy.logoutPending.portal')).not.toBeNull();
    expect(localStorage.getItem('wahy.logoutPending.staff')).toBeNull(); // علامة منفصلة لكل جلسة
  });
  it('F2: a failed pending portal logout retry blocks data (like staff) until retried or cancelled', async () => {
    window.history.replaceState(null, '', '/portal');
    localStorage.setItem('wahy.logoutPending.portal', String(Date.now()));
    logoutStatus = 500;
    await render(<Portal />);
    expect(host.querySelector('[role="alert"]')).not.toBeNull(); // وقف، مكملش تحميل
    expect(meCalls).toBe(0); // مفيش بيانات قبل ما الخروج يتحسم
    expect(localStorage.getItem('wahy.logoutPending.portal')).not.toBeNull(); // العلامة فضلت
    logoutStatus = 200;
    await click('جرّب تاني');
    expect(localStorage.getItem('wahy.logoutPending.portal')).toBeNull();
    expect(meCalls).toBeGreaterThanOrEqual(1); // بعد نجاح الخروج التحميل كمل
  });
  it('F2: stay signed in cancels the pending marker and loads', async () => {
    window.history.replaceState(null, '', '/portal');
    localStorage.setItem('wahy.logoutPending.portal', String(Date.now()));
    logoutStatus = 500;
    await render(<Portal />);
    await click('خليك مسجّل دخول');
    expect(localStorage.getItem('wahy.logoutPending.portal')).toBeNull();
    expect(meCalls).toBeGreaterThanOrEqual(1);
    expect(host.textContent).toContain('السلام عليكم يا Amina');
  });
  it('R4: a thrown fetch (real offline) during the pending-logout retry shows the retry screen and never calls /portal/me', async () => {
    window.history.replaceState(null, '', '/portal');
    localStorage.setItem('wahy.logoutPending.portal', String(Date.now()));
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/portal/logout') throw new TypeError('offline'); // fetch بترفض مش بترجع 500
      if (url === '/api/portal/me') { meCalls++; return response(meView); }
      return response({ ok: true });
    });
    await render(<Portal />);
    expect(host.textContent).toContain('مقدرناش نسجّل خروجك'); // شاشة إعادة المحاولة مش loading للأبد
    expect(meCalls).toBe(0);
  });
  // QA 4 Dec 2026: إيميل زي «abc» كان بيرجّع صفحة خطأ عامة والفورم بتختفي — لازم رسالة تحت الخانة والفورم تفضل.
  it('an invalid email shows an inline error and keeps the form (no request, value kept)', async () => {
    window.history.replaceState(null, '', '/portal');
    meStatus = 401; // مفيش جلسة ← شاشة الدخول
    await render(<Portal />);
    const input = host.querySelector('input[type="email"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'abc');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('ابعتلي رابط');
    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/portal/login')).toBe(false); // مفيش طلب أصلًا
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('name@example.com');
    const after = host.querySelector('input[type="email"]') as HTMLInputElement;
    expect(after).not.toBeNull(); // الفورم لسه موجودة
    expect(after.value).toBe('abc'); // والقيمة اللي كتبها فاضلة
  });

  // QA 4 Dec 2026 (أحمد: لينك جديد طلع «not valid»): التحميل مبيكمّلش الرابط — الضغط بس هو اللي بيكمّله.
  it('opening a link does not consume it; the button consumes it and a rejection shows the error', async () => {
    window.history.replaceState(null, '', '/portal#t=fake-link-token');
    verifyStatus = 401; meStatus = 401;
    await render(<Portal />);
    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/portal/verify')).toBe(false); // مفيش استهلاك عند التحميل
    await click('افتح صفحة الأسرة');
    expect(fetchMock.mock.calls.filter((c) => c[0] === '/api/portal/verify')).toHaveLength(1);
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.textContent).not.toContain('السلام عليكم');
    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/portal/logout')).toBe(false);
  });

  // QA 4 Dec 2026 (أحمد): 429/5xx مش «الرابط منتهي» — مشكلة مؤقتة وزرار «جرّب تاني» بيكمّل بنفس التوكن.
  it('a 429 on open is a temporary problem and retry keeps the same link', async () => {
    window.history.replaceState(null, '', '/portal#t=temp-token');
    vi.stubGlobal('fetch', fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/portal/verify') return response({ error: { code: 'rate_limited', reason: 'too_many_attempts' } }, 429);
      if (url === '/api/portal/me') return response({ error: { code: 'unauthorized' } }, 401);
      return response({ error: { code: 'not_found' } }, 404);
    }));
    await render(<Portal />);
    await click('افتح صفحة الأسرة');
    expect(host.textContent).toContain('محاولات كتير');
    expect(host.textContent).not.toContain('خلصت مدته');
    await click('جرّب تاني');
    const calls = fetchMock.mock.calls.filter((c) => c[0] === '/api/portal/verify');
    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[1]![1]!.body)).t).toBe('temp-token'); // نفس التوكن، مش رابط ضاع
  });

  // QA 4 Dec 2026: التوكن بيتخزن في sessionStorage لحد ما الفتح ينجح، و?t= بيتنقل لـ#t= والعنوان بيتنضّف.
  it('a reload keeps the link until it is opened, and ?t= moves out of the query string', async () => {
    window.history.replaceState(null, '', '/portal?t=kept-token');
    meStatus = 401;
    await render(<Portal />);
    expect(window.location.search).toBe(''); // ?t= اتشال من العنوان
    expect(sessionStorage.getItem('wahy_portal_token')).toBe('kept-token');
    await act(async () => root.unmount());
    window.history.replaceState(null, '', '/portal'); // إعادة تحميل: العنوان بقى نضيف
    root = createRoot(host);
    await render(<Portal />);
    await click('افتح صفحة الأسرة');
    const calls = fetchMock.mock.calls.filter((c) => c[0] === '/api/portal/verify');
    expect(JSON.parse(String(calls.at(-1)![1]!.body)).t).toBe('kept-token');
  });

  // ومع جلسة سارية، الصفحة بتفتح على بيانات صاحب الجلسة من غير ما تلمس الرابط خالص.
  it('a live session opens straight away and never consumes the link', async () => {
    window.history.replaceState(null, '', '/portal#t=fake-link-token');
    verifyStatus = 401; meStatus = 200;
    await render(<Portal />);
    expect(host.textContent).toContain('السلام عليكم يا Amina');
    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/portal/verify')).toBe(false);
  });
});
