// لوحة المالك = ملخص الأقسام: كل رقم في الرئيسية لازم يساوي الرقم اللي في شاشة تفاصيله، لأنه جاي من نفس الدالة ونفس الفلاتر.
// الاختبار ده بيعرض اللوحة وبعدها كل شاشة تفاصيل على نفس الـ backend الوهمي، ويقارن الرقمين. كل القيم وهمية.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me, Role } from '../api';
import { ROLE_GRANTS } from '../../contracts/permissions';
import { OwnerDashboard, DASHBOARD_GAPS, DASHBOARD_SOURCES, canSeeOwnerDashboard } from '../OwnerDashboard';
import { Home } from '../Home';
import { Reports } from '../../modules/reports/ui/Reports';
import { SystemHealth } from '../../modules/reports/ui/SystemHealth';
import { Corrections } from '../../modules/billing/ui/Corrections';
import { Subscriptions } from '../../modules/subscriptions/ui/Subscriptions';
import { Tasks } from '../../modules/tasks/ui/Tasks';
import { sub } from '../../modules/subscriptions/ui/__tests__/fixtures';

const me = (role: Role): Me => ({ user: { id: 'fictional-' + role, name: 'اسم تجريبي', username: 'fake', role, totp_enabled: true, mfa_required: false }, permissions: Object.keys(ROLE_GRANTS[role]) });
const meta = { source: 'system', timezone: 'Africa/Cairo' };
const s = (n: number) => ({ count: n, small_sample: n < 20 });
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const funnel = (from: string, to: string) => ({ ...meta, basis: 'event_date', from, to, to_exclusive: true, summary_status: 'available', entered: { new_conversation: 30, qualified: 21, trial_booked: 12, trial_attended: 9, paid: 4 }, converted: 4, samples: { entered: { new_conversation: s(30), qualified: s(21), trial_booked: s(12), trial_attended: s(9), paid: s(4) }, converted: s(4) } });
const ratios = { converted_per_attended: { numerator: 4, denominator: 9, percent: 44.44, small_sample: true }, converted_per_new_conversation_stage: { numerator: 4, denominator: 30, percent: 13.33, small_sample: false } };
const hoursFor = (month: string) => ({ ...meta, month, opening_hours: 120, closing_hours: 128, added_hours: 14, stopped_hours: 6, hours_churn_percent: 5, student_churn_percent: 4, students_active_start: 40, students_stopped: 2, samples: { hours_churn: s(40), student_churn: s(40), opening_students: s(40), stopped_students: s(2) } });
const health={...meta,as_of:'2026-11-29T10:00:00.000Z',today:'2026-11-29',cron:{every5m:{status:'ok',at:'2026-11-29T09:58:00.000Z',last_success_at:'2026-11-29T09:58:00.000Z',duration_ms:20,last_success_age_ms:120000,threshold_ms:7200000,stale:false},daily:{status:'stale',at:'2026-11-27T01:00:00.000Z',last_success_at:'2026-11-27T01:00:00.000Z',duration_ms:900,last_success_age_ms:205200000,threshold_ms:93600000,stale:true}},events:{status:'failed',failed_count:2,retryable_failed_count:1,max_attempts:5},jobs:{status:'ok',queued_count:0,running_count:0,failed_count:0,backlog_count:0,backlog_status:'ok',failed_status:'ok'},daily_stats:{status:'ok',window:'current_month_to_date',window_days:29,metrics:[{metric_key:'a',last_stat_date:'2026-11-29',source_current:true,status:'ok'}]},system_alerts:{status:'stale',open_count:3,due_today:2,overdue:1,planned:0,undated:0,due_total:3}};
const ULID = (n: number) => '01ARZ3NDEKTSV4RRFFQ69G5F' + 'ABCDEFGHJK'[n]! + 'A';
const task = (n: number) => ({ id: ULID(n), scope: 'system', family_id: null, teacher_id: null, subscription_id: null, type_key: 'system_alert', due_at: '2026-11-2' + n + 'T12:00:00.000Z', assignee_id: 'fictional-owner', status: 'open', version: 1 });
const subs = (status: 'active' | 'paused', n: number) => Array.from({ length: n }, (_, i) => ({ ...sub, id: `fictional-sub-${status}-${i}`, status, paused_at: status === 'paused' ? sub.start_date : null, pause_return_date: status === 'paused' ? '2026-12-20' : null, pause_reservation_state: status === 'paused' ? 'held' : null }));
const overdue = (currency: 'USD' | 'EGP', balances: number[]) => ({ currency, grace_days: 7, cutoff: '2026-11-23', invoices: balances.map((b, i) => ({ id: `fictional-inv-${currency}-${i}`, family_id: 'fictional-family', due_date: '2026-11-01', total: b + 1000, allocated: 1000, balance: b, marked: false, currency })) });

function backend(url: string) {
  const u = new URL(url, 'https://fictional.invalid'), q = u.searchParams;
  if (u.pathname === '/api/reports/funnel') return response(funnel(q.get('from')!, q.get('to')!));
  if (u.pathname === '/api/reports/hours') return response(hoursFor(q.get('month')!));
  if (u.pathname === '/api/reports/weekly') return response({ ...meta, report: 'weekly', as_of: 'x', period: { from: '2026-11-22', to: '2026-11-29' }, funnel: funnel('2026-11-22', '2026-11-29'), event_flow_ratios: ratios });
  if (u.pathname === '/api/reports/monthly') { const month = q.get('month')!, [y, m] = month.split('-').map(Number) as [number, number], prev = m === 1 ? (y - 1) + '-12' : y + '-' + String(m - 1).padStart(2, '0'), next = m === 12 ? (y + 1) + '-01' : y + '-' + String(m + 1).padStart(2, '0');
    return response({ ...meta, report: 'monthly', month, previous_month: prev, period: { from: month + '-01', to: next + '-01' }, previous_period: { from: prev + '-01', to: month + '-01' }, current: { funnel: funnel(month + '-01', next + '-01'), event_flow_ratios: ratios, hours: null }, previous: { funnel: funnel(prev + '-01', month + '-01'), event_flow_ratios: { ...ratios, converted_per_attended: { numerator: 1, denominator: 8, percent: 12.5, small_sample: true } }, hours: null }, stop_reasons: null }); }
  if (u.pathname === '/api/reports/system-health') return response(health);
  if (u.pathname === '/api/billing/overdue') return response(q.get('currency') === 'USD' ? overdue('USD', [25000, 15050, 9900]) : overdue('EGP', [120000]));
  if (u.pathname === '/api/subscriptions') return response({ subscriptions: q.get('status') === 'paused' ? subs('paused', 2) : q.get('status') === 'active' ? subs('active', 7) : [...subs('active', 7), ...subs('paused', 2)] });
  if (u.pathname === '/api/tasks') return response({ rows: [task(1), task(2), task(3)], next_cursor: null });
  if (u.pathname.startsWith('/api/settings/labels/') || u.pathname === '/api/labels') return response({ labels: [] });
  return response({ error: { code: 'not_found' } }, 404);
}

let host: HTMLDivElement, root: Root;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('fetch', vi.fn(async (url: string) => backend(url))); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = async (node: React.ReactNode) => { await act(async () => root.render(node)); await act(async () => {}); };
const kpi = (id: string) => host.querySelector(`[data-kpi="${id}"] [data-value]`)?.getAttribute('data-value') ?? null;
/** الرقم اللي جوه كارت Metric في شاشة التقارير بعنوانه. */
const metric = (label: string) => [...host.querySelectorAll('.reports-metric')].find(a => a.querySelector('h4')?.textContent === label)?.querySelector('.reports-number, .reports-value, strong, [class*=number]')?.textContent?.replace(/[^\d.,-]/g, '') ?? [...host.querySelectorAll('.reports-metric')].find(a => a.textContent?.includes(label))?.textContent ?? null;

describe('every dashboard number = the number on its detail screen', () => {
  const owner = me('owner');
  it('hours churn = Reports › الساعات', async () => {
    await render(<OwnerDashboard me={owner} onNavigate={() => {}} />); const d = kpi('hours-churn');
    expect(d).toBe('5');
    await render(<Reports me={owner} initialTab="hours" />);
    expect(metric('معدل فقد الساعات')).toContain(d!);
  });
  // QA 4 Dec 2026: العينة الصغيرة (٤ من ٩) بتتعرض «عينة صغيرة جداً» في التقارير، فلازم الكارت يقول نفس الكلام
  // بدل ما يعرض نسبة 44.44% مش معروضة في شاشة التفاصيل — الرقم في الرئيسية = الرقم في التفاصيل.
  it('paid ÷ attended = Reports › تقرير المالك الشهري (same default month)', async () => {
    await render(<OwnerDashboard me={owner} onNavigate={() => {}} />);
    expect(host.querySelector('[data-kpi="conversion"]')?.textContent).toContain('عينة صغيرة جداً');
    expect(kpi('conversion')).toBe('small');
    await render(<Reports me={owner} initialTab="monthly" />);
    const card = [...host.querySelectorAll('.reports-metric')].find(a => a.querySelector('h4')?.textContent === 'اتحوّلوا ÷ حضروا التجربة');
    expect(card?.textContent).toContain('عينة صغيرة جداً');
    expect(host.textContent).not.toContain('44.44');
  });
  it('trials booked = Reports › التقرير الأسبوعي', async () => {
    await render(<OwnerDashboard me={owner} onNavigate={() => {}} />); const d = kpi('trials-week');
    expect(d).toBe('12');
    await render(<Reports me={owner} initialTab="weekly" />);
    expect(metric('أسر دخلت مرحلة تجربة محجوزة')).toContain(d!);
  });
  it('overdue count and balance = المدينون المتأخرون (USD)', async () => {
    await render(<OwnerDashboard me={owner} onNavigate={() => {}} />);
    const d = kpi('overdue'), dashText = host.querySelector('[data-kpi="overdue"] .dash-money > span')?.textContent;
    expect(d).toBe('3');
    await render(<Corrections me={owner} />);
    const detail = host.querySelector('[data-overdue-count]');
    expect(detail?.getAttribute('data-overdue-count')).toBe(d);
    const money = (t: string | null | undefined) => (t ?? '').match(/[\d,.]+\s*(USD|\$)|\$\s*[\d,.]+|[\d,.]{4,}/)?.[0];
    expect(money(detail?.textContent)).toBe(money(dashText));
  });
  it('active subscriptions = Subscriptions filtered to active', async () => {
    await render(<OwnerDashboard me={owner} onNavigate={() => {}} />); const d = kpi('active-subs');
    expect(d).toBe('7');
    await render(<Subscriptions me={owner} initialStatus="active" />);
    expect(String(host.querySelectorAll('table tbody tr').length)).toBe(d);
  });
  it('open tasks = Tasks (default «مفتوحة»)', async () => {
    await render(<OwnerDashboard me={owner} onNavigate={() => {}} />); const d = kpi('open-tasks');
    expect(d).toBe('3');
    await render(<Tasks me={owner} onOpenFamily={() => {}} />);
    expect(String(host.querySelectorAll('table tbody tr').length)).toBe(d);
  });
  it('system alerts read the same health report as صحة السيستم', async () => {
    await render(<OwnerDashboard me={owner} onNavigate={() => {}} />);
    expect(host.querySelector('.dash-health .h-failed')).not.toBeNull();
    await render(<SystemHealth me={owner} />);
    expect(host.textContent).toContain('فشلت نهائيًا');
  });
});

describe('cards open their detail screen', () => {
  it('each card navigates to its source', async () => {
    const nav = vi.fn();
    await render(<OwnerDashboard me={me('owner')} onNavigate={nav} />);
    const click = async (id: string) => act(async () => host.querySelector<HTMLButtonElement>(`[data-kpi="${id}"]`)!.click());
    await click('overdue'); await click('hours-churn'); await click('conversion'); await click('trials-week'); await click('active-subs'); await click('open-tasks');
    expect(nav.mock.calls).toEqual([['corrections'], ['reports', { tab: 'hours' }], ['reports', { tab: 'monthly' }], ['reports', { tab: 'weekly' }], ['subscriptions', { status: 'active' }], ['tasks']]);
  });
});

describe('no fake numbers', () => {
  it('gaps are listed without any digits', async () => {
    await render(<OwnerDashboard me={me('owner')} onNavigate={() => {}} />);
    const gaps = host.querySelector('.dash-gaps')!;
    expect(gaps.querySelectorAll('li')).toHaveLength(DASHBOARD_GAPS.length);
    for (const li of gaps.querySelectorAll('li strong')) expect(li.textContent).not.toMatch(/\d/);
  });
  it('unavailable hours churn shows «غير متاح» with its reason, never a percent sign', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const r = await backend(url);
      if (!url.includes('/reports/hours')) return r;
      const j = await r.json() as Record<string, unknown>; j.hours_churn_percent = null;
      return response(j);
    }));
    await render(<OwnerDashboard me={me('owner')} onNavigate={() => {}} />);
    const t = host.querySelector('[data-kpi="hours-churn"]')?.textContent ?? '';
    expect(t).toContain('غير متاح');
    expect(t).toContain('مفيش ساعات افتتاحية');
    expect(t).not.toContain('%');
  });
  it('a failing source shows its own error, not zero', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('/reports/hours') ? response({ error: { code: 'internal' } }, 500) : backend(url)));
    await render(<OwnerDashboard me={me('owner')} onNavigate={() => {}} />);
    expect(host.querySelector('[data-kpi="hours-churn"]')?.textContent).toContain('معرفتش أحمّل. حدّث الصفحة وجرّب تاني.');
    expect(kpi('active-subs')).toBe('7');
  });
  it('م214: the conversion KPI is named by what it divides, says it can pass 100%, and the revenue entry is no longer listed as a gap', async () => {
    await render(<OwnerDashboard me={me('owner')} onNavigate={() => {}} />);
    const t = host.querySelector('[data-kpi="conversion"]')?.textContent ?? '';
    expect(t).toContain('اتحوّلوا ÷ حضروا التجربة'); expect(t).not.toContain('أكتر من 100%'); expect(t).not.toContain('المدفوع ÷ الحاضرين');
    expect(DASHBOARD_GAPS.map(g => g.label)).not.toContain('إجمالي الإيراد الشهري');
  });
  it('م214: over 100% the conversion KPI says why', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { const r = await backend(url); if (!url.includes('/reports/monthly')) return r; const j = await r.json() as any; j.current.event_flow_ratios.converted_per_attended.percent = 120; return response(j); }));
    await render(<OwnerDashboard me={me('owner')} onNavigate={() => {}} />);
    expect(host.querySelector('[data-kpi="conversion"]')?.textContent).toContain('أكتر من 100%، فيه تسجيل بعد التجربة');
  });
  it('م214: active subscriptions at the page limit show «N+», open tasks show the server total or the row count, never blank', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url, 'https://fictional.invalid');
      if (u.pathname === '/api/subscriptions' && u.searchParams.get('status') === 'active') return response({ subscriptions: subs('active', 101) });
      if (u.pathname === '/api/tasks') return response({ rows: Array.from({ length: 8 }, (_, i) => task(i)), next_cursor: null, total: null });
      return backend(url);
    }));
    await render(<OwnerDashboard me={me('owner')} onNavigate={() => {}} />);
    expect(host.querySelector('[data-kpi="open-tasks"] [data-value]')?.textContent).toBe('8');
    expect(host.querySelector('[data-kpi="active-subs"] [data-value]')?.textContent).toMatch(/^\d+$|^\d+\+$/);
    expect(host.querySelector('#dash-tasks-h ~ * [data-showing], [data-showing]')?.textContent).toContain('أول 6');
  });
  it('م214: the paused table gives empty names and fields real words and says how many rows it shows', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url, 'https://fictional.invalid');
      if (u.pathname === '/api/subscriptions' && u.searchParams.get('status') === 'paused') return response({ subscriptions: subs('paused', 10).map(r => ({ ...r, paused_at: '2026-11-20T10:00:00.000Z', pause_hold_until: '2026-12-25', pause_warning_on: '2026-12-18' })) });
      return backend(url);
    }));
    await render(<OwnerDashboard me={me('owner')} onNavigate={() => {}} />);
    const panel = host.querySelector('#dash-paused-h')!.closest('section')!;
    expect(panel.textContent).not.toContain('—');
    expect(panel.textContent).toContain('أسرة بدون اسم'); expect(panel.textContent).toContain('طفل بدون اسم');
    expect(panel.querySelector('[data-showing]')?.textContent).toContain('أول 8');
  });
  it('only owner and admin get the dashboard; others keep the simple home', async () => {
    expect((['owner', 'admin', 'marketing', 'sales', 'coordinator', 'teacher'] as Role[]).filter(r => canSeeOwnerDashboard(me(r)))).toEqual(['owner', 'admin']);
    await render(<Home me={me('teacher')} onNavigate={() => {}} />);
    expect(host.querySelector('.owner-dash')).toBeNull();
  });
  it('sources are the detail screens\' defaults', () => {
    expect(DASHBOARD_SOURCES.tasks).toEqual({ status: 'open', scope: '' });
    expect(DASHBOARD_SOURCES.subscriptions('active').status).toBe('active');
  });
});
