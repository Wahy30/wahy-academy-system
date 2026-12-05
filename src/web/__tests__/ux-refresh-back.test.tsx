// طلبات أحمد (UX): الريفرش يحافظ على الشاشة، Back ميسجلش خروج أبدًا، وبس الـ 401 المؤكد على فحص الجلسة هو اللي بيخرج.
// إصلاحات اتأكدت على الـ tip: C5 (أي خطأ في /auth/me كان بيسجل خروج)، C15 (401 واحد من نداء بيانات كان بيسجل خروج فوري)،
// مكانش فيه أي حالة في الـ URL (الريفرش بيرجع للرئيسية وBack بيخرج من التطبيق).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { type Me } from '../api';
import { openPage } from './shell-nav';
import { parseHash, toHash } from '../hash-route';
import { ROLE_GRANTS } from '../../contracts/permissions';
const fakeMe = (): Me => ({ user: { id: 'fictional-user-a', name: 'موظف تجريبي', username: 'fictional', role: 'owner', totp_enabled: true, mfa_required: false }, permissions: Object.keys(ROLE_GRANTS.owner) });
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let host: HTMLDivElement, root: Root;
const render = async (el: React.ReactElement) => { await act(async () => { root.render(el); }); };
// صفحة الأقسام مالهاش كنترول بانل، فالعنوان بييجي من عنوان الصفحة نفسه
const title = () => host.querySelector('.topbar-title strong')?.textContent ?? host.querySelector('.launcher-title')?.textContent;
const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent === label);
// القائمة الأفقية بتعرض صفحات القسم الحالي: الصفحة بتتوصل من الرئيسية → القسم → الصفحة.
const buttonOrPage = async (label: string) => button(label) ?? await openPage(host, label, act);
const click = async (label: string) => { const b = await buttonOrPage(label); expect(b, 'button ' + label).toBeDefined(); await act(async () => { b!.click(); }); };
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.clear(); localStorage.clear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });
const baseMocks = (me: () => Promise<Response>) => vi.fn(async (url: string) => {
  if (url === '/api/auth/me') return me();
  if (url === '/api/users') return response({ users: [] });
  if (url === '/api/settings/labels/stages') return response({ labels: [] });
  if (url === '/api/meta/connection') return response({ configured: false, connection_status: 'not_configured', pull_status: 'not configured' });
  return response({ error: { code: 'not_found' } }, 404);
});

describe('hash-route helpers', () => {
  it('round-trips page/family/args and rejects unknown pages', () => {
    expect(parseHash('#/families/abc?tab=x&status=y')).toEqual({ page: 'families', familyId: 'abc', args: { tab: 'x', status: 'y' } });
    expect(parseHash('#/billing')).toEqual({ page: 'billing', args: {} });
    expect(parseHash('#/nope')).toBeNull();
    expect(parseHash('')).toBeNull();
    expect(parseHash('#/')).toBeNull();
    expect(toHash({ page: 'families', familyId: 'a b', args: { status: 'late' } })).toBe('#/families/a%20b?status=late');
    expect(toHash({ page: 'home', args: {} })).toBe('#/home');
  });
  it('a malformed (bad-encoding) hash parses to null instead of throwing (H2)', () => {
    expect(parseHash('#/families/%')).toBeNull();
    expect(parseHash('#/families/%E0%A4%A')).toBeNull();
    expect(() => parseHash('#/billing/xyz?tab=__proto__')).not.toThrow();
  });
});

describe('session survival (C5/C15)', () => {
  it('a 500 on the session check at boot shows a retry screen, not the login screen', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', baseMocks(async () => (++calls === 1 ? response({ error: { code: 'internal' } }, 500) : response(fakeMe()))));
    await render(<App />);
    expect(host.querySelector('h1')?.textContent).not.toBe('سيستم وحي'); // مش شاشة دخول
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await click('إعادة المحاولة');
    expect(button('تسجيل الخروج')).toBeDefined(); // إعادة المحاولة بتجيب الجلسة
  });
  it('a network failure on the session check at boot does not show the login screen', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', baseMocks(async () => { if (++calls === 1) throw new TypeError('failed to fetch'); return response(fakeMe()); }));
    await render(<App />);
    expect(host.querySelector('h1')?.textContent).not.toBe('سيستم وحي');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });
  it('a definite 401 on the session check logs out', async () => {
    vi.stubGlobal('fetch', baseMocks(async () => response({ error: { code: 'unauthorized' } }, 401)));
    await render(<App />);
    expect(host.querySelector('h1')?.textContent).toBe('سيستم وحي');
  });
  it('a 401 from a data call re-checks the session instead of an instant logout (C15)', async () => {
    let meCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/auth/me') { meCalls++; return response(fakeMe()); } // الجلسة سليمة عند إعادة الفحص
      if (url === '/api/users') return response({ error: { code: 'unauthorized' } }, 401); // نداء بيانات واحد رجع 401
      if (url === '/api/settings/labels/stages') return response({ labels: [] });
      if (url === '/api/meta/connection') return response({ configured: false, connection_status: 'not_configured', pull_status: 'not configured' });
      return response({ error: { code: 'not_found' } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    await render(<App />);
    await click('المستخدمين'); // شاشة بتعمل نداء البيانات اللي بيرجع 401
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(button('تسجيل الخروج')).toBeDefined(); // متسجلش خروج
    expect(meCalls).toBeGreaterThanOrEqual(2); // اتعمل إعادة فحص فعلية
  });
  it('session expiry (401 on the session check) logs out AND wipes local drafts (stricter default until the owner decides)', async () => {
    localStorage.setItem('wahy.draft.issueInvoice.u.f', '{}');
    vi.stubGlobal('fetch', baseMocks(async () => response({ error: { code: 'unauthorized' } }, 401)));
    await render(<App />);
    expect(host.querySelector('h1')?.textContent).toBe('سيستم وحي');
    expect(localStorage.getItem('wahy.draft.issueInvoice.u.f')).toBeNull(); // مسودة فيها أسر ومبالغ متفضلش على جهاز مشترك بعد انتهاء الجلسة
  });
  it('a successful logout wipes local drafts (D3)', async () => {
    localStorage.setItem('wahy.draft.issueInvoice.u.f', '{}');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/auth/me') return response(fakeMe());
      if (url === '/api/auth/logout') return response({ ok: true });
      if (url === '/api/users') return response({ users: [] });
      if (url === '/api/settings/labels/stages') return response({ labels: [] });
      if (url === '/api/meta/connection') return response({ configured: false, connection_status: 'not_configured', pull_status: 'not configured' });
      return response({ error: { code: 'not_found' } }, 404);
    }));
    await render(<App />);
    await click('تسجيل الخروج');
    expect(host.querySelector('h1')?.textContent).toBe('سيستم وحي');
    expect(localStorage.getItem('wahy.draft.issueInvoice.u.f')).toBeNull();
  });
});

describe('hash routing (refresh keeps the page; Back stays in the app)', () => {
  // قرار أحمد 4 Dec 2026: المسار المحظور مابيتحولش للرئيسية بصمت — رسالة واضحة والرابط يفضل زي ما هو.
  it('boot with a hash the role cannot open keeps the link and shows the reason (H1)', async () => {
    window.history.replaceState(null, '', '/#/users'); // المستخدمين: users.manage — المدرس ممنوع
    const teacher = (): Me => ({ user: { id: 'fictional-teacher', name: 'معلم تجريبي', username: 'fteacher', role: 'teacher', totp_enabled: true, mfa_required: false }, permissions: Object.keys(ROLE_GRANTS.teacher) });
    vi.stubGlobal('fetch', baseMocks(async () => response(teacher())));
    await render(<App />);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('الصفحة مش متاحة لحسابك'); // مفيش شاشة مالك/إدارة اتعرضت
    expect(window.location.hash).toBe('#/users'); // الرابط بيفضل زي ما المستخدم فتحه
  });
  it('popstate to a forbidden page keeps the link and shows the reason (H1)', async () => {
    const teacher = (): Me => ({ user: { id: 'fictional-teacher', name: 'معلم تجريبي', username: 'fteacher', role: 'teacher', totp_enabled: true, mfa_required: false }, permissions: Object.keys(ROLE_GRANTS.teacher) });
    vi.stubGlobal('fetch', baseMocks(async () => response(teacher())));
    await render(<App />);
    window.history.pushState({ who: 'fictional-teacher' }, '', '#/users');
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('الصفحة مش متاحة لحسابك');
    expect(window.location.hash).toBe('#/users');
  });
  it('popstate to an entry tagged with a previous user goes home, never to that user\'s page (M4)', async () => {
    vi.stubGlobal('fetch', baseMocks(async () => response(fakeMe())));
    await render(<App />);
    await click('المستخدمين');
    expect(title()).toBe('المستخدمين');
    window.history.replaceState({ who: 'fictional-user-someone-else' }, '', '#/users'); // محاكاة مدخل من جلسة مستخدم سابق
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(title()).not.toBe('المستخدمين');
    expect(window.location.hash).toBe('#/launcher');
  });
  it('popstate to an UNTAGGED entry is the user\'s own hash navigation: follows the hash, and the entry gets tagged (C1 + D-ADD-01)', async () => {
    vi.stubGlobal('fetch', baseMocks(async () => response(fakeMe())));
    await render(<App />);
    await click('المستخدمين');
    expect(title()).toBe('المستخدمين');
    window.history.replaceState(null, '', '#/users'); // مدخل قديم بلا صاحب
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    // D-ADD-01: مدخل بلا صاحب = تنقّل الهاش بتاع المستخدم نفسه، مش مدخل حد تاني (مدخل مستخدم تاني بيروّح للرئيسية: اختبار M4 فوق)
    expect(title()).toBe('المستخدمين');
    expect((window.history.state as { who?: string } | null)?.who).toBe('fictional-user-a');
  });
  it('boot tags the current entry with the signed-in user without changing the URL (C1)', async () => {
    window.history.replaceState(null, '', '/#/users');
    vi.stubGlobal('fetch', baseMocks(async () => response(fakeMe())));
    await render(<App />);
    expect(title()).toBe('المستخدمين'); // الرابط اتحافظ عليه
    expect((window.history.state as { who?: string } | null)?.who).toBe('fictional-user-a');
  });
  it('boot with a page+tab the role cannot read keeps the link and shows the reason (B2/B4: #/reports?tab=ads as sales)', async () => {
    window.history.replaceState(null, '', '/#/reports?tab=ads');
    const sales = (): Me => ({ user: { id: 'fictional-sales', name: 'مبيعات تجريبي', username: 'fsales', role: 'sales', totp_enabled: true, mfa_required: false }, permissions: Object.keys(ROLE_GRANTS.sales) });
    vi.stubGlobal('fetch', baseMocks(async () => response(sales())));
    await render(<App />);
    // المبيعات reports.read=team مش all: الصفحة نفسها مقفولة له — ومفيش دور يفتح التقارير من غير قراءة الإعلانات (owner/admin/marketing بس)، فسيناريو التاب الممنوع مش موجود أصلًا عند الطرف (B2 اتأكد إنه مش بق).
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('الصفحة مش متاحة لحسابك');
    expect(window.location.hash).toBe('#/reports?tab=ads');
  });
  it('real history.back() to a previous entry re-tagged as another user bounces home (M4/C1, real traversal)', async () => {
    window.history.replaceState(null, '', '/');
    vi.stubGlobal('fetch', baseMocks(async () => response(fakeMe())));
    await render(<App />);
    await click('المستخدمين');
    expect(window.location.hash).toBe('#/users'); // entry1: who=a
    await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 20)); }); // entry0: who=a
    window.history.replaceState({ who: 'fictional-user-b' }, '', window.location.href); // نفس المدخل اتسرق/اتبصّى من مستخدم تاني
    await act(async () => { window.history.forward(); await new Promise((r) => setTimeout(r, 20)); }); // entry1
    await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 20)); }); // رجوع حقيقي للمدخل الأجنبي
    expect(title()).not.toBe('المستخدمين');
    expect(window.location.hash).toBe('#/launcher');
  });
  it('a malformed hash on boot shows home, not a white screen (H2)', async () => {
    window.history.replaceState(null, '', '/#/families/%E0%A4%A');
    vi.stubGlobal('fetch', baseMocks(async () => response(fakeMe())));
    await render(<App />);
    expect(host.textContent).toBeTruthy(); // اتعرضت شاشة سليمة
    expect(title()).not.toBe('الأسر');
  });
  it('boot lands on the page named in the hash, not home', async () => {
    window.history.replaceState(null, '', '/#/users');
    vi.stubGlobal('fetch', baseMocks(async () => response(fakeMe())));
    await render(<App />);
    expect(title()).toBe('المستخدمين');
  });
  it('an unknown or stale hash falls back to home without a crash', async () => {
    window.history.replaceState(null, '', '/#/not-a-page');
    vi.stubGlobal('fetch', baseMocks(async () => response(fakeMe())));
    await render(<App />);
    expect(host.querySelector('.launcher-title')?.textContent).toBe('أكاديمية وحي');
  });
  it('navigation writes the hash and popstate restores the previous page (Back never reaches login)', async () => {
    window.history.replaceState(null, '', '/');
    vi.stubGlobal('fetch', baseMocks(async () => response(fakeMe())));
    await render(<App />);
    expect(host.querySelector('.launcher-title')?.textContent).toBe('أكاديمية وحي');
    await click('المستخدمين');
    expect(title()).toBe('المستخدمين');
    expect(window.location.hash).toBe('#/users');
    await act(async () => { window.history.back(); await new Promise(r => setTimeout(r, 20)); });
    // كروت الأقسام بقت روابط <a> (تصميم أحمد)، فـBack بيرجع لآخر صفحة جوه التطبيق مش للأقسام بالضرورة
    expect(host.querySelector('.launcher-title, .topbar-title strong')).toBeTruthy();
    expect(host.querySelector('h1')?.textContent).not.toBe('سيستم وحي');
  });
});
