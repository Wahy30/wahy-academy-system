// المرحلة 2 في الواجهة: الصفحات حسب الدور، ربط respond.io write-only للمالك بس، وحارس الإرسال ظاهر قبل الطلب. كل القيم وهمية.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { RespondioConnection } from '../../modules/conversations/ui/RespondioConnection';
import { Conversations } from '../../modules/conversations/ui/Conversations';
import { ROLE_GRANTS } from '../../contracts/permissions';
import type { Me, Role } from '../api';
import { menuItem, openPage } from './shell-nav';

const response = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const me = (role: Role): Me => ({ user: { id: 'fictional-user', name: 'اسم تجريبي', username: 'fictional', role, totp_enabled: true, mfa_required: false }, permissions: Object.keys(ROLE_GRANTS[role]) });
let host: HTMLDivElement, root: Root;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === label);
const click = async (label: string) => { const b = button(label) ?? await openPage(host, label, act); expect(b).toBeDefined(); await act(async () => b!.click()); };

it('pages follow the role grants', async () => {
  let actor = me('owner');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/auth/me' ? response(actor) : response({ items: [], labels: [] })));
  await act(async () => root.render(<App />));
  const expected: Record<Role, [boolean, boolean, boolean]> = { owner: [true, true, true], admin: [true, true, true], marketing: [true, true, false], sales: [true, true, true], coordinator: [true, false, true], accountant: [false, false, false], teacher: [false, false, true] };
  for (const role of Object.keys(expected) as Role[]) {
    actor = me(role); await act(async () => window.dispatchEvent(new Event('focus')));
    expect([Boolean(await menuItem(host,'المحادثات',act)), Boolean(await menuItem(host,'الإرسال لشريحة',act)), Boolean(await menuItem(host,'تقارير التقدم',act))]).toEqual(expected[role]);
  }
});

it('respond.io card is owner-only in settings', async () => {
  let actor = me('owner');
  const fetcher = vi.fn(async (url: string) => url === '/api/auth/me' ? response(actor) : response({ labels: [], settings: [], items: [] }));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(<App />)); await click('الإعدادات'); await click('الربط والتكاملات');
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="إدارة ربط respond.io"]')!.click());
  expect(host.textContent).toContain('ربط respond.io');
  actor = me('admin'); fetcher.mockClear(); await act(async () => window.dispatchEvent(new Event('focus')));
  expect(host.textContent).not.toContain('ربط respond.io');
  expect(fetcher.mock.calls.some(c => c[0] === '/api/conversations/connection')).toBe(false);
});

it('respond.io token is write-only: cleared after save and never rendered', async () => {
  const fake = 'fictional-respondio-token-xyz';
  let state = { configured: false, key_available: true, has_api_token: false, has_webhook_key: false, channel_id: null, business_number: null, test_status: 'not_tested', test_error: null, tested_at: null, last_webhook_at: null, last_webhook_rejected_at: null, sending_enabled: false, lifecycle_sync: false, webhook_path: '/api/webhooks/respondio' };
  const posts: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') { posts.push(JSON.parse(String(init.body))); state = { ...state, configured: true, has_api_token: true }; return response(state); }
    return response(state);
  }));
  await act(async () => root.render(<RespondioConnection />));
  const token = host.querySelector<HTMLInputElement>('input[type=password]')!;
  token.value = fake;
  await act(async () => host.querySelector('form')!.requestSubmit());
  expect(token.value).toBe('');
  expect(posts[0]).toMatchObject({ api_token: fake });
  expect(host.innerHTML).not.toContain(fake);
  expect(host.textContent).toContain('مفتاح الوصول محفوظ');
});

it('closed window: free text is blocked in the UI with the reason', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('/api/conversations?')) return response({ sla_minutes: 60, items: [{ family_id: 'fam_fx', parent_name: 'أسرة تجريبية', awaiting_since: '2026-11-29T10:00:00Z', escalated_at: null, window_24h_until: null, last_client_msg_at: '2026-11-29T10:00:00Z', last_body: 'سلام', last_direction: 'in', waiting_work_minutes: 90 }] });
    if (url === '/api/conversations/fam_fx') return response({ family: { id: 'fam_fx', updated_at: 'x', parent_name: 'أسرة تجريبية', contact_opt_out: false, priority: null, priority_suggested: null, priority_suggested_reason: null }, phone: null, window: null, window_open: false, sending_enabled: true, text_block: 'window_closed', us_number: true, messages: [] });
    if (url === '/api/assistant/status') return response({ enabled: false, available: true, neurons_today: 0, daily_limit: 8000 });
    return response({ items: [] });
  }));
  await act(async () => root.render(<Conversations me={me('sales')} />));
  expect(host.textContent).toContain('متأخر');
  await click('فتح');
  expect(host.textContent).toContain('نافذة الرد مقفولة');
  expect(button('إرسال')!.disabled).toBe(true);
  expect(button('اكتبلي مسودة متابعة')).toBeUndefined();
});

it('weekly summary card and family conversation entry point', async () => {
  const { WeeklySummary } = await import('../../modules/assistant/ui/WeeklySummary');
  const { FamilyPhase2 } = await import('../../modules/families/ui/FamilyPhase2');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/assistant/weekly-summary') return response({ summary: { id: 'd1', body: 'ملخص تجريبي', status: 'ready', created_at: '2026-11-28T06:00:00Z' } });
    return response({ items: [], allowed_now: false });
  }));
  await act(async () => root.render(<><WeeklySummary /><FamilyPhase2 me={me('sales')} familyId="fam_fx" closed={false} /></>));
  expect(host.textContent).toContain('ملخص تجريبي');
  expect(button('فتح المحادثة')).toBeDefined();
});
