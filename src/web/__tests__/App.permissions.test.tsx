import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { type Me, type Role } from '../api';
import { ROLE_GRANTS } from '../../contracts/permissions';
import { PermissionGate } from '../components';
import { menuItem, openPage } from './shell-nav';

const fakeMe = (role: Role, id = 'fictional-user-a'): Me => ({ user: { id, name: 'موظف تجريبي', username: 'fictional', role, totp_enabled: true, mfa_required: false }, permissions: Object.keys(ROLE_GRANTS[role]) });
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
describe('App permission and session boundaries', () => {
  let host: HTMLDivElement, root: Root, me: Me, nextMe: Promise<Response> | null, nextLogout: Promise<Response> | null;
  let fetchMock: ReturnType<typeof vi.fn>;
  const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent === label);
  // كارت القسم بيفتح أول صفحة في القسم، مش الصفحة اللي اسمها زي القسم — فبنكمل للعنصر في منيو القسم.
  const click = async (label: string) => {
    let b = button(label);
    if (b?.classList.contains('section-card')) { await act(async () => { b!.click(); }); b = button(label); }
    b = b ?? await openPage(host, label, act);
    expect(b).toBeDefined(); await act(async () => { b!.click(); });
  };
  const focus = async () => { await act(async () => { window.dispatchEvent(new Event('focus')); }); };
  const render = async () => { await act(async () => { root.render(<App />); }); };
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); me = fakeMe('owner'); nextMe = null; nextLogout = null;
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/auth/me') { const pending = nextMe; nextMe = null; return pending ?? response(me); }
      if (url === '/api/auth/logout') return nextLogout ?? response({});
      if (url === '/api/users') return response({ users: [] });
      if (url === '/api/settings/labels/stages') return response({ labels: [{ key: 'new_conversation', label: 'مرحلة تجريبية', default_label: 'محادثة جديدة', customized: true }] });
      if (url === '/api/meta/connection') return response({configured:false,connection_status:'not_configured',pull_status:'not configured'});
      return response({ error: { code: 'not_found' } }, 404);
    }); vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();  window.history.replaceState(null, '', '/'); });
  it('hides_navigation_without_read_permission', async () => {
    await render();
    for (const role of ['owner', 'admin', 'marketing', 'sales', 'coordinator', 'teacher'] as const) {
      me = fakeMe(role); await focus();
      expect(Boolean(await menuItem(host,'الأسر',act))).toBe(role !== 'teacher');
      expect(Boolean(await menuItem(host,'مراحل المبيعات',act))).toBe(role !== 'teacher');
      expect(Boolean(await menuItem(host,'المستخدمين',act))).toBe(role === 'owner');
      expect(Boolean(await menuItem(host,'الاستيراد',act))).toBe(role === 'owner' || role === 'admin');
    }
  });
  it('blocks_page_render_without_permission', async () => {
    await render(); await click('الأسر'); expect(host.querySelector('main h2')?.textContent).toBe('الأسر');
    me = fakeMe('teacher'); await focus();
    expect(host.querySelector('main h2')).toBeNull(); expect(host.querySelector('main [role="alert"]')).not.toBeNull();
    me = fakeMe('owner'); await focus(); await click('مراحل المبيعات');
    me = fakeMe('teacher'); await focus(); expect(host.querySelector('main h2')).toBeNull();
  });
  it('protects_existing_users_page_and_does_not_fetch_after_revocation', async () => {
    await render(); await click('المستخدمين'); expect(fetchMock.mock.calls.some(c => c[0] === '/api/users')).toBe(true);
    fetchMock.mockClear(); me = fakeMe('admin'); await focus();
    expect(host.querySelector('main h2')).toBeNull();
    expect(fetchMock.mock.calls.some(c => c[0] === '/api/users')).toBe(false);
  });
  it('requires_import_role_even_if_permission_is_present', async () => {
    me = fakeMe('sales'); me.permissions.push('imports.manage'); await render();
    expect(button('الاستيراد')).toBeUndefined();
  });
  it('hides_write_actions_for_read_only_users', async () => {
    await act(async () => root.render(<PermissionGate me={fakeMe('marketing')} permission="families.write"><button>حفظ تجريبي</button></PermissionGate>));
    expect(button('حفظ تجريبي')).toBeUndefined();
    await act(async () => root.render(<PermissionGate me={fakeMe('sales')} permission="families.write"><button>حفظ تجريبي</button></PermissionGate>));
    expect(button('حفظ تجريبي')).toBeDefined();
  });
  it('unmounts_protected_pages_on_logout', async () => {
    await render(); await click('المستخدمين'); const d = deferred<Response>(); nextLogout = d.promise;
    await click('تسجيل الخروج'); expect(host.querySelector('nav')).toBeNull(); expect(host.querySelector('main h2')).toBeNull();
    await act(async () => d.resolve(response({}))); expect(host.querySelector('nav')).toBeNull();
  });
  it('clears_data_when_user_changes', async () => {
    await render(); await click('المستخدمين'); expect(host.querySelector('main h2')).not.toBeNull();
    me = fakeMe('owner', 'fictional-user-b'); await focus();
    expect(host.querySelector('main h2')).toBeNull(); expect(host.querySelector('main')?.textContent).toContain('اختر القسم');
  });
  it('clears_page_state_after_permission_change', async () => {
    await render(); await click('الإعدادات');
    expect(host.querySelector<HTMLInputElement>('main input')?.value).toBe('مرحلة تجريبية');
    // A changed access key must remount the page even when its read permission remains.
    fetchMock.mockClear(); me = { ...me, permissions: me.permissions.filter(p => p !== 'settings.manage') };
    await focus();
    expect(fetchMock.mock.calls.some(c => c[0] === '/api/settings/labels/stages')).toBe(true);
    expect(host.querySelector<HTMLInputElement>('main input')?.disabled).toBe(true);
  });
  it('ignores_stale_response_after_logout', async () => {
    await render(); const d = deferred<Response>(); nextMe = d.promise; await focus();
    await click('تسجيل الخروج'); await act(async () => d.resolve(response(me)));
    expect(host.querySelector('nav')).toBeNull(); expect(host.querySelector('.login')).not.toBeNull();
  });
  it('non_auth_401_rechecks_session_and_stays_when_valid', async () => {
    // القاعدة (أحمد/Gemini C15): 401 من نداء بيانات بيعمل إعادة فحص للجلسة؛ /auth/me سليم ← مفيش خروج. الخروج بس من 401 مؤكد على فحص الجلسة.
    await render(); fetchMock.mockImplementation(async (url: string) => url === '/api/users' ? response({ error: { code: 'unauthorized' } }, 401) : response(me));
    await click('المستخدمين');
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(host.querySelector('nav')).not.toBeNull(); expect(host.querySelector('.login')).toBeNull();
  });
});
