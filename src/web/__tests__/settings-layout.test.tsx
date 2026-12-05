// شاشة الإعدادات المقسومة: التابات حسب الدور، كروت حالة الربط، وحالات التحميل/الفراغ/الخطأ. كل القيم وهمية.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { Settings, settingsTabs } from '../../modules/core/ui/Settings';
import { HEALTH, INTEGRATIONS } from '../../modules/core/ui/IntegrationsOverview';
import { ROLE_GRANTS } from '../../contracts/permissions';
import type { Me, Role } from '../api';

const response = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const me = (role: Role): Me => ({ user: { id: 'fictional-user', name: 'اسم تجريبي', username: 'fictional', role, totp_enabled: true, mfa_required: false }, permissions: Object.keys(ROLE_GRANTS[role]) });
let host: HTMLDivElement, root: Root;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); sessionStorage.clear(); window.history.replaceState(null, '', '/'); });
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>('button, a.launcher-link')].find(b => b.textContent === label);
const click = async (label: string) => { const b = button(label); expect(b, label).toBeDefined(); await act(async () => b!.click()); };
const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('.settings-tabs button')].map(b => b.textContent);
const stages = { labels: [{ key: 'new_conversation', label: 'محادثة جديدة', default_label: 'محادثة جديدة', customized: false }] };

describe('tabs follow the role', () => {
  it('pure rule', () => {
    expect(settingsTabs({ admin: false, owner: false, oldChats: false })).toEqual(['stages']);
    expect(settingsTabs({ admin: true, owner: false, oldChats: false })).toEqual(['stages', 'operations', 'templates', 'backup']);
    expect(settingsTabs({ admin: true, owner: true, oldChats: true })).toEqual(['stages', 'academy', 'operations', 'templates', 'integrations', 'backup', 'oldChats']);
  });
  it('in the app: owner sees all, admin no integrations, teacher one section without a tab bar', async () => {
    let actor = me('owner');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/auth/me' ? response(actor) : url === '/api/settings/labels/stages' ? response(stages) : response({ items: [], settings: [] })));
    await act(async () => root.render(<App />)); await click('الإعدادات');
    expect(tabs()).toEqual(['أسماء المراحل', 'بيانات الأكاديمية', 'التشغيل والمتابعة', 'قوالب الرسايل', 'الربط والتكاملات', 'النسخ الاحتياطي', 'استيراد المحادثات القديمة']);
    expect(button('المستخدمين والصلاحيات')).toBeDefined();
    actor = me('admin'); await act(async () => window.dispatchEvent(new Event('focus')));
    expect(tabs()).toEqual(['أسماء المراحل', 'التشغيل والمتابعة', 'قوالب الرسايل', 'النسخ الاحتياطي']);
    expect(button('المستخدمين والصلاحيات')).toBeUndefined();
    actor = me('teacher'); await act(async () => window.dispatchEvent(new Event('focus')));
    expect(host.querySelector('.settings-tabs')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('table input')?.disabled).toBe(true);
  });
});

describe('integration health from the real status endpoints', () => {
  it('only the integrations the system really has', () => {
    expect(INTEGRATIONS.map(i => i.key)).toEqual(['respondio', 'metaSpend', 'metaCapi', 'paypal', 'gmail', 'drive']);
    expect(INTEGRATIONS.map(i => i.name).join(' ')).not.toMatch(/WhatsApp Cloud/i);
  });
  it('garbled or old responses never crash', () => {
    for (const k of Object.keys(HEALTH) as (keyof typeof HEALTH)[]) for (const v of [null, undefined, 'x', 1, [], {}]) expect(HEALTH[k](v).label).toBe('الحالة مش متاحة');
  });
  it('maps each state', () => {
    const r = { configured: true, key_available: true, test_status: 'connected', sending_enabled: true, last_webhook_at: '2026-11-29T10:00:00Z', last_webhook_rejected_at: '2026-11-30T10:00:00Z' };
    expect(HEALTH.respondio(r).tone).toBe('error');
    expect(HEALTH.respondio({ ...r, last_webhook_rejected_at: null }).tone).toBe('ok');
    expect(HEALTH.respondio({ ...r, configured: false }).tone).toBe('off');
    expect(HEALTH.respondio({ ...r, key_available: false }).tone).toBe('error');
    expect(HEALTH.metaSpend({ configured: true, connection_status: 'connected', pull_status: 'ready' }).tone).toBe('ok');
    expect(HEALTH.metaSpend({ configured: false, connection_status: 'not_configured', pull_status: 'not configured' }).tone).toBe('off');
    const capi = { configured: true, key_available: true, test_status: 'connected', capi_enabled: true, events: { failed: 2 } };
    expect(HEALTH.metaCapi(capi)).toMatchObject({ tone: 'error', label: '2 حدث فشل في الإرسال لميتا' });
    expect(HEALTH.metaCapi({ ...capi, events: { failed: 0 }, capi_enabled: false }).tone).toBe('warn');
    expect(HEALTH.paypal({ configured: true, key_available: true, test_status: 'connected', enabled: true, mode: 'live' })).toMatchObject({ tone: 'ok', detail: 'حقيقي (Live)' });
    expect(HEALTH.gmail({ linked: false, client_saved: true }).tone).toBe('off');
    expect(HEALTH.gmail({ linked: true, test_status: 'connected', from_address: 'school@example.test' }).tone).toBe('ok');
    expect(HEALTH.drive({ enabled: true, link: { linked: true }, last: { status: 'failed' } }).tone).toBe('error');
    expect(HEALTH.drive({ enabled: false, link: { linked: false }, last: null }).tone).toBe('off');
  });
});

describe('screen states', () => {
  it('stage labels: error with retry, then the table', async () => {
    let fail = true;
    vi.stubGlobal('fetch', vi.fn(async () => fail ? response({ error: { code: 'internal' } }, 500) : response(stages)));
    await act(async () => root.render(<Settings canEdit />));
    expect(host.querySelector('[role=alert]')).not.toBeNull(); expect(host.querySelector('table')).toBeNull();
    fail = false; await click('تحديث البيانات');
    expect(host.querySelector<HTMLInputElement>('table input')?.value).toBe('محادثة جديدة');
  });
  it('stage labels: empty state', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ labels: [] })));
    await act(async () => root.render(<Settings canEdit />));
    expect(host.textContent).toContain('مفيش مراحل متسجلة لسه.');
  });
  it('owner integrations: cards load, one failing card shows its own error, nothing secret mounted until «إدارة»', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url === '/api/auth/me') return response(me('owner'));
      if (url === '/api/paylinks/connection') return response({ error: { code: 'internal' } }, 500);
      if (url === '/api/conversations/connection') return response({ configured: false, key_available: true, test_status: 'not_tested' });
      return response({ labels: [], items: [], settings: [] });
    });
    vi.stubGlobal('fetch', fetcher);
    await act(async () => root.render(<App />)); await click('الإعدادات'); await click('الربط والتكاملات');
    expect(host.querySelectorAll('.integration-card')).toHaveLength(6);
    expect(host.querySelector('.integration-card.tone-error')?.textContent).toContain('PayPal');
    expect(host.querySelector('.integration-card.tone-off')?.textContent).toContain('respond.io');
    expect(host.querySelector('input[type=password]')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="إدارة ربط respond.io"]')!.click());
    expect(host.querySelector('input[type=password]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="إدارة ربط Google Drive"]')!.click());
    expect(host.querySelector('.settings-tabs button[aria-pressed=true]')?.textContent).toBe('النسخ الاحتياطي');
  });
  it('coming back from the Gmail consent page opens the Gmail card so the link can finish', async () => {
    sessionStorage.setItem('wahy.gmailLink', '1'); window.history.replaceState(null, '', '/?code=fictional-code&state=fictional-state');
    const fetcher = vi.fn(async (url: string, _init?: RequestInit) => url === '/api/auth/me' ? response(me('owner')) : response({ labels: [], items: [], settings: [] }));
    vi.stubGlobal('fetch', fetcher);
    await act(async () => root.render(<App />));
    expect(host.querySelector('.settings-tabs button[aria-pressed=true]')?.textContent).toBe('الربط والتكاملات');
    expect(fetcher.mock.calls.some(([url, init]) => url === '/api/email/connection/finish' && init?.method === 'POST')).toBe(true);
  });
});
