// QA على 22ff327: أي لينك مباشر في الهاش لازم يفتح شاشته مهما كانت طريقة الدخول (لينك ملزوق، تاب جديد،
// من غير history state)، والصلاحيات زي ما هي: route مش مسموح بيرجع للرئيسية. بيانات وهمية.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { Me } from '../api';
import { ROLE_GRANTS } from '../../contracts/permissions';
import type { Role } from '../../contracts/types';

const me = (role: Role): Me => ({ user: { id: 'fictional-user-' + role, name: 'موظف تجريبي', username: 'fictional', role, totp_enabled: true, mfa_required: false }, permissions: Object.keys(ROLE_GRANTS[role]) });
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let host: HTMLDivElement, root: Root;
const render = async (el: React.ReactElement) => { await act(async () => { root.render(el); }); };
// عنوان الصفحة نفسه: اللانشر عنوانه «أكاديمية وحي» (وبقى فوقه breadcrumb «الأقسام» في الشريط الرفيع — بند 5)، والباقي من الـbreadcrumb.
// مقيد بـ .launcher-shell عشان محتوى اللانشر بيفضل في الـDOM لحظة تحميل الشاشة الكسولة الجديدة.
const title = () => host.querySelector('.launcher-shell .launcher-title')?.textContent ?? host.querySelector('.topbar-title strong')?.textContent;
const boot = (role: Role) => vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/auth/me' ? response(me(role)) : response({ error: { code: 'not_found' } }, 404)));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.clear(); localStorage.clear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('لينك مباشر في الهاش', () => {
  it('تاب جديد من غير history state بيفتح الشاشة المطلوبة', async () => {
    window.history.replaceState(null, '', '/#/ledgerReports');
    boot('owner');
    await render(<App />);
    expect(title()).toBe('تقارير الحسابات وإقفال الشهر');
    expect(window.location.hash).toBe('#/ledgerReports');
  });

  it('لينك اتلزق في تاب شغّال (hashchange من غير popstate) بينقل للشاشة', async () => {
    window.history.replaceState(null, '', '/#/');
    boot('owner');
    await render(<App />);
    expect(title()).toBe('أكاديمية وحي'); // صفحة الأقسام بقت تصميم أحمد: العنوان «وحي أكاديمي» وتحته «اختر القسم»
    await act(async () => {
      window.history.replaceState(null, '', '/#/ledgerAccounts');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(title()).toBe('شجرة الحسابات');
  });

  it('D-ADD-01: تنقّل الهاش في تاب مفتوح بيجيب popstate كمان — الشاشة تتغيّر والهاش يفضل زي ما هو', async () => {
    window.history.replaceState(null, '', '/#/');
    boot('owner');
    await render(<App />);
    expect(title()).toBe('أكاديمية وحي'); // صفحة الأقسام بقت تصميم أحمد: العنوان «وحي أكاديمي» وتحته «اختر القسم»
    await act(async () => {
      // زي المتصفح بالظبط: مدخل جديد بـ state فاضي، وبعده popstate ثم hashchange
      window.history.replaceState(null, '', '/#/families');
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(title()).toBe('الأسر');
    expect(window.location.hash).toBe('#/families');
  });

  it('صفحة مش مسموحة للدور بتطلّع رسالة ومين صاحب القرار بدل الرجوع الصامت', async () => {
    window.history.replaceState(null, '', '/#/users');
    boot('teacher');
    await render(<App />);
    const alert = host.querySelector('main [role=alert]')?.textContent ?? '';
    expect(alert).toContain('الصفحة مش متاحة لحسابك');
    expect(alert).toContain('كلّم المالك');
    // الرابط بيفضل زي ما المستخدم فتحه، مفيش إعادة توجيه صامتة
    expect(window.location.hash).toBe('#/users');
  });

  it('#/home لسه بيفتح داشبورد الأكاديمية (الافتراضي بقى #/launcher)', async () => {
    window.history.replaceState(null, '', '/#/home');
    boot('owner');
    await render(<App />);
    expect(title()).toBe('الرئيسية');
    expect(window.location.hash).toBe('#/home');
  });

  it('هاش لصفحة مش معروفة بيرجع للرئيسية', async () => {
    window.history.replaceState(null, '', '/#/notAPage');
    boot('owner');
    await render(<App />);
    expect(title()).toBe('أكاديمية وحي'); // صفحة الأقسام بقت تصميم أحمد: العنوان «وحي أكاديمي» وتحته «اختر القسم»
  });
});
