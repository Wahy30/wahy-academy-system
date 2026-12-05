// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// jsdom DOM/CSS assertions, not rendered screenshots or measured layout.
import { act } from 'react';
import { addDays,cairoToday } from '../../shared/time';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { App } from '../App';
import { DecisionMetrics } from '../../modules/reports/ui/DecisionMetrics';
import { formatMetric, reasonLabel } from '../../modules/reports/ui/decisionMetrics';
import { me, without, response, deferred } from '../../modules/subscriptions/ui/__tests__/fixtures';
import { decisionFixture } from './decision-metrics.fixture';
import { openPage } from './shell-nav';

let host: HTMLDivElement, root: Root;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = async () => { await act(async () => root.render(<DecisionMetrics />)); };
const card = (currency: string, key: string) => host.querySelector('[data-currency="' + currency + '"] [data-metric="' + key + '"]')!;
const value = (currency: string, key: string) => card(currency, key).querySelector('.decision-value')?.textContent;
const click = async (label: string) => { const b = [...host.querySelectorAll('button')].find(x => x.textContent === label) ?? await openPage(host, label, act); expect(b).toBeDefined(); await act(async () => b!.click()); };

it('loads the exact GET, then renders two independent currency sections and eight metrics each', async () => {
  const d = deferred<Response>(), fetcher = vi.fn(() => d.promise); vi.stubGlobal('fetch', fetcher);
  await render(); expect(host.querySelector('[role="status"]')?.textContent).toContain('جاري التحميل'); expect(host.querySelector('[data-metric]')).toBeNull();
  expect(fetcher).toHaveBeenCalledWith('/api/reports/decision-metrics?month='+addDays(cairoToday(new Date()).slice(0,7)+'-01',-1).slice(0,7), expect.objectContaining({ method: 'GET', cache: 'no-store' }));
  await act(async () => d.resolve(response(decisionFixture)));
  expect(host.querySelectorAll('[data-currency]')).toHaveLength(2);
  for (const c of ['USD', 'EGP']) expect(host.querySelectorAll('[data-currency="' + c + '"] [data-metric]')).toHaveLength(8);
  expect(value('USD', 'cost_per_paid_conversion_ad_only')).toBe('20.00 USD'); expect(value('EGP', 'cost_per_paid_conversion_ad_only')).toBe('90.00 EGP');
  expect(host.textContent).not.toContain('110.00'); expect(value('USD', 'ltv_cash')).toBe('45.00 USD');
  expect(value('USD', 'roas')).toBe('1.50x'); expect(value('USD', 'roi')).toBe('-12.50%'); expect(value('EGP', 'roi')).toBe('0.00%');
  expect(value('USD', 'payback_months')).toBe('3 شهر');
  const trials = host.querySelector('[aria-label="الترجمات"]')!; expect(trials.textContent).toContain('التجارب الحاضرة'); expect(trials.querySelector('.decision-value')?.textContent).toBe('24'); expect(trials.closest('[data-currency]')).toBeNull();
});
it('explains unavailable data, withholds small sensitive samples and never leaks exact n', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response(decisionFixture))); await render();
  for (const [key, reason] of [['cac_full','تكلفة المبيعات مش محددة'], ['ltv_cash','فترة نضج الدفعة ماكتملتش'], ['ltv_revenue','عينة صغيرة'], ['roas','نقص أو عدم اكتمال بيانات الإنفاق'], ['payback_months','مفيش مقام']] as const) {
    expect(value('EGP', key)).toBe('غير متاح'); expect(card('EGP', key).textContent).toContain(reason);
  }
  expect(card('EGP','ltv_to_cac').querySelector('.screen-badge')?.textContent).toBe('عينة صغيرة'); expect(value('EGP','ltv_to_cac')).toBe('غير متاح'); expect(card('EGP','ltv_to_cac').textContent).not.toContain('19');
  expect(reasonLabel('stale_spend')).toBe('نقص أو عدم اكتمال بيانات الإنفاق'); expect(reasonLabel('fictional-secret')).not.toContain('fictional-secret');
  expect(formatMetric(Number.MAX_SAFE_INTEGER, 'minor', 'USD')).toBe('90,071,992,547,409.91 USD');
});
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// jsdom structure and native disclosure state only; not a screenshot or measurement of CSS layout.
it('groups display-available headlines before compact unavailable rows per currency at 390px', async () => {
  host.style.width = '390px'; vi.stubGlobal('innerWidth', 390); vi.stubGlobal('fetch', vi.fn(async () => response(decisionFixture))); await render();
  const usd = host.querySelector('[data-currency="USD"]')!, egp = host.querySelector('[data-currency="EGP"]')!;
  expect(usd.getAttribute('aria-label')).toBe('USD'); expect(egp.getAttribute('aria-label')).toBe('EGP');
  expect(usd.querySelectorAll('.decision-available .decision-grid .card[data-metric]')).toHaveLength(8); expect(usd.querySelector('details')).toBeNull();
  const available = egp.querySelector('.decision-available')!, details = egp.querySelector<HTMLDetailsElement>('details.decision-unavailable')!;
  expect(available.getAttribute('aria-label')).toBe('المؤشرات المتاحة'); expect(available.nextElementSibling).toBe(details);
  expect([...available.querySelectorAll('[data-metric]')].map(m => m.getAttribute('data-metric'))).toEqual(['cost_per_paid_conversion_ad_only', 'roi']);
  expect(details.querySelector('summary')?.textContent).toBe('غير متاحة الآن'); expect(details.open).toBe(false);
  expect([...details.querySelectorAll('.decision-metric--unavailable[data-metric]')].map(m => m.getAttribute('data-metric'))).toEqual(['cac_full', 'ltv_cash', 'ltv_revenue', 'roas', 'payback_months', 'ltv_to_cac']);
  expect(details.querySelector('.card[data-metric]')).toBeNull(); expect(details.querySelector('bdi')).toBeNull(); expect(value('EGP', 'roi')).toBe('0.00%');
  await act(async () => details.querySelector('summary')!.click()); expect(details.open).toBe(true);
  expect(card('EGP', 'cac_full').textContent).toContain('تكلفة المبيعات مش محددة'); expect(card('EGP', 'ltv_to_cac').textContent).not.toContain('2.30x');
  await act(async () => details.querySelector('summary')!.click()); expect(details.open).toBe(false);
});
it('groups missing, duplicate, invalid and all-unavailable metrics without inventing values', async () => {
  const [first, second, third, fourth] = decisionFixture.currencies[0]!.metrics;
  const metrics = [{ ...first!, value: null, availability: 'available' as const }, second!, second!, { ...third!, unit: 'bp' as const }, { ...fourth!, value: Number.MAX_SAFE_INTEGER + 1 }];
  vi.stubGlobal('fetch', vi.fn(async () => response({ ...decisionFixture, currencies: [{ currency: 'USD', metrics }] }))); await render();
  const usd = host.querySelector('[data-currency="USD"]')!, details = usd.querySelector<HTMLDetailsElement>('details')!;
  expect(usd.querySelector('.decision-available')?.textContent).toContain('مفيش مؤشرات متاحة دلوقتي.'); expect(usd.querySelector('.decision-grid')).toBeNull();
  expect(details.open).toBe(false); expect(details.querySelectorAll('.decision-metric--unavailable')).toHaveLength(8);
  expect([...details.querySelectorAll('.decision-value')].map(v => v.textContent)).toEqual(Array(8).fill('غير متاح'));
  expect(card('USD', 'cac_full').textContent).toContain('البيانات المطلوبة مش مكتملة'); expect(card('USD', 'roas').textContent).toContain('البيانات المطلوبة مش مكتملة');
  expect(host.querySelector('[data-currency="EGP"]')).toBeNull();
});
it('renders empty and unavailable trials separately', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response({ ...decisionFixture, currencies: [], attended_trials: { value: null, availability: 'unavailable', reason_code: 'zero_denominator' } })));
  await render(); expect(host.querySelector('[role="status"]')?.textContent).toContain('لا توجد مؤشرات'); expect(host.querySelector('[data-metric]')).toBeNull();
  expect(host.querySelector('.decision-trials .decision-value')?.textContent).toBe('غير متاح');
});
it('renders safe error and retries without stale metrics', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(response({ error: { code: 'internal', message: 'fictional-secret' } }, 500)).mockResolvedValueOnce(response(decisionFixture));
  vi.stubGlobal('fetch', fetcher); await render(); expect(host.querySelector('[role="alert"]')).not.toBeNull(); expect(host.textContent).not.toContain('fictional-secret'); expect(host.querySelector('[data-metric]')).toBeNull();
  await click('تحديث البيانات'); expect(host.querySelector('[role="alert"]')).toBeNull(); expect(host.querySelectorAll('[data-metric]')).toHaveLength(16);
});
it('390px: explicit RTL, isolated Latin money, mobile-first CSS without fixed minimums', async () => {
  host.style.width = '390px'; vi.stubGlobal('innerWidth', 390); vi.stubGlobal('fetch', vi.fn(async () => response(decisionFixture))); await render();
  expect(host.querySelector('.decision-screen')?.getAttribute('dir')).toBe('rtl'); expect(host.querySelector('[data-metric] bdi')?.getAttribute('dir')).toBe('ltr'); expect(host.querySelector('table')).toBeNull();
  const style = document.createElement('style'); style.textContent = readFileSync(new NodeURL('../../modules/reports/ui/decisionMetrics.css', import.meta.url), 'utf8'); document.head.append(style);
  try {
    const rules = Array.from(style.sheet!.cssRules).filter(r => r.type === 1) as CSSStyleRule[];
    const declaration = (selector: string, property: string) => rules.find(r => r.selectorText.split(',').map(s => s.trim()).includes(selector))?.style.getPropertyValue(property).trim();
    expect(declaration('.decision-grid', 'grid-template-columns')).toBe('minmax(0, 1fr)'); expect(declaration('.decision-metric', 'min-width')).toBe('0'); expect(declaration('.decision-screen','overflow-wrap')).toBe('anywhere'); expect(declaration('.decision-value','overflow-wrap')).toBe('anywhere');
  } finally { style.remove(); }
});
it('routes owner/admin only with all financial scopes and stops showing data after revocation', async () => {
  let actor = me('owner');
  const fetcher = vi.fn(async (url: string) => url === '/api/auth/me' ? response(actor) : response(decisionFixture)); vi.stubGlobal('fetch', fetcher);
  await act(async () => root.render(<App />)); await click('لوحة القرارات'); expect(host.querySelectorAll('[data-metric]')).toHaveLength(16);
  for (const next of [without(me('owner'), 'billing.read'), without(me('owner'), 'adSpend.read'), without(me('owner'), 'reports.read'), me('marketing'), me('sales'), me('teacher'), me('coordinator')]) {
    actor = next; fetcher.mockClear(); await act(async () => window.dispatchEvent(new Event('focus')));
    expect([...host.querySelectorAll('nav button')].some(b => b.textContent === 'لوحة القرارات')).toBe(false); expect(host.querySelector('[data-metric]')).toBeNull();
    expect(fetcher.mock.calls.some(c => c[0].startsWith('/api/reports/decision-metrics?month='))).toBe(false);
  }
  actor = me('admin'); await act(async () => window.dispatchEvent(new Event('focus'))); expect(host.querySelectorAll('[data-metric]')).toHaveLength(16);
});

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
it('shows independent observed day coverage at 390px, and never invents missing coverage', async () => {
  host.style.width='390px';vi.stubGlobal('innerWidth',390);
  const full={observed_days:31,expected_days:31,day_coverage_complete:true,basis:'day_coverage_assumed_complete',reason_code:null};
  const partial={...full,observed_days:30,day_coverage_complete:false,reason_code:'incomplete_period'};
  let data:unknown={...decisionFixture,spend_coverage:{USD:full,EGP:partial}};
  vi.stubGlobal('fetch',vi.fn(async()=>response(data)));await render();
  const coverage=(currency:string)=>host.querySelector('[data-currency="'+currency+'"] [data-spend-coverage]')!;
  expect(coverage('USD').textContent).toContain('31/31');expect(coverage('USD').textContent).toContain('اكتمال مفترض');
  expect(coverage('EGP').textContent).toContain('30/31');expect(coverage('EGP').textContent).toContain('أيام ناقصة');
  expect(coverage('USD').querySelector('bdi')?.getAttribute('dir')).toBe('ltr');
  data={...decisionFixture,spend_coverage:{USD:{...full,observed_days:32},EGP:{...partial,observed_days:0,reason_code:'missing_source'}}};
  await click('تحديث المؤشرات');
  expect(coverage('USD').textContent).toContain('غير متاحة');
  expect(coverage('EGP').textContent).toContain('0/31');expect(coverage('EGP').textContent).toContain('لا توجد أيام مرصودة');
  data=decisionFixture;await click('تحديث المؤشرات');
  for(const currency of ['USD','EGP'])expect(coverage(currency).textContent).toContain('غير متاحة');
});

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
// Coverage is display-only; mutation names identify the production branch each case pins.
const thirtyDayFixture={...decisionFixture,period:{from:'2026-09-01',to:'2026-10-01'}};
const full30={observed_days:30,expected_days:30,day_coverage_complete:true,basis:'day_coverage_assumed_complete',reason_code:null} as const;
const partial30={...full30,observed_days:12,day_coverage_complete:false,reason_code:'incomplete_period'} as const;
const zero30={...partial30,observed_days:0,reason_code:'missing_source'} as const;
const coverageLine=(currency:'USD'|'EGP')=>host.querySelector('[data-currency="'+currency+'"] [data-spend-coverage]')!;
function expectCoverage(currency:'USD'|'EGP',ratio:string,status:string){
  const line=coverageLine(currency);
  expect(line.textContent).toBe('تغطية أيام الإنفاق: '+ratio+' · '+status);
  expect(line.querySelectorAll('bdi')).toHaveLength(1);expect(line.querySelector('bdi[dir="ltr"]')?.textContent).toBe(ratio);
}
it.each([
  {coverage:full30,ratio:'30/30',status:'كل الأيام مرصودة (اكتمال مفترض)',mutation:'M01 drop full-status wording'},
  {coverage:partial30,ratio:'12/30',status:'أيام ناقصة',mutation:'M02 remove ltr from partial coverage bdi'},
  {coverage:zero30,ratio:'0/30',status:'لا توجد أيام مرصودة',mutation:'M03 treat zero observed as unavailable'},
])('renders $ratio with exact status and isolated numbers ($mutation)',async({coverage,ratio,status})=>{
  vi.stubGlobal('fetch',vi.fn(async()=>response({...thirtyDayFixture,spend_coverage:{USD:coverage}})));await render();
  expectCoverage('USD',ratio,status);
});
it.each([
  {name:'null coverage',invalid:null,mutation:'M04 remove null guard'},
  {name:'wrong basis',invalid:{...partial30,basis:'period_flow'},mutation:'M05 remove basis check'},
  {name:'missing basis',invalid:{...partial30,basis:undefined},mutation:'M05 remove basis check'},
  {name:'fractional observed',invalid:{...partial30,observed_days:12.5},mutation:'M06 remove observed integer check'},
  {name:'string observed',invalid:{...partial30,observed_days:'12'},mutation:'M06 remove observed integer check'},
  {name:'missing observed',invalid:{...partial30,observed_days:undefined},mutation:'M06 remove observed integer check'},
  {name:'fractional expected',invalid:{...partial30,expected_days:30.5},mutation:'M07 remove expected integer check'},
  {name:'string expected',invalid:{...partial30,expected_days:'30'},mutation:'M07 remove expected integer check'},
  {name:'missing expected',invalid:{...partial30,expected_days:undefined},mutation:'M07 remove expected integer check'},
  {name:'expected 27',invalid:{...partial30,expected_days:27},mutation:'M08 remove minimum expected bound'},
  {name:'expected 32',invalid:{...partial30,expected_days:32},mutation:'M09 remove maximum expected bound'},
  {name:'negative observed',invalid:{...partial30,observed_days:-1},mutation:'M10 remove nonnegative observed bound'},
  {name:'observed exceeds expected',invalid:{...partial30,observed_days:31},mutation:'M11 remove observed upper bound'},
  {name:'partial marked complete',invalid:{...partial30,day_coverage_complete:true,reason_code:null},mutation:'M12 remove completeness consistency check'},
  {name:'full marked incomplete',invalid:{...full30,day_coverage_complete:false,reason_code:'incomplete_period'},mutation:'M12 remove completeness consistency check'},
  {name:'nonboolean completeness',invalid:{...partial30,day_coverage_complete:0},mutation:'M13 coerce completeness to boolean'},
  {name:'missing completeness',invalid:{...partial30,day_coverage_complete:undefined},mutation:'M13 coerce completeness to boolean'},
  {name:'complete with nonnull reason',invalid:{...full30,reason_code:'incomplete_period'},mutation:'M14 remove reason consistency check'},
  {name:'partial with missing-source reason',invalid:{...partial30,reason_code:'missing_source'},mutation:'M14 remove reason consistency check'},
  {name:'zero with incomplete-period reason',invalid:{...zero30,reason_code:'incomplete_period'},mutation:'M14 remove reason consistency check'},
  {name:'partial with unknown reason',invalid:{...partial30,reason_code:'fictional-invalid'},mutation:'M14 remove reason consistency check'},
  {name:'complete with missing reason',invalid:{...full30,reason_code:undefined},mutation:'M14 remove reason consistency check'},
])('rejects $name without throwing ($mutation)',async({invalid})=>{
  vi.stubGlobal('fetch',vi.fn(async()=>response({...thirtyDayFixture,spend_coverage:{USD:invalid,EGP:full30}})));
  await expect(render()).resolves.toBeUndefined();
  expect(coverageLine('USD').textContent).toBe('تغطية أيام الإنفاق: غير متاحة');expect(coverageLine('USD').querySelector('bdi')).toBeNull();
  expectCoverage('EGP','30/30','كل الأيام مرصودة (اكتمال مفترض)');
  expect(host.querySelector('[role="alert"]')).toBeNull();expect(host.querySelectorAll('[data-metric]')).toHaveLength(16);
});
it('isolates currency coverage on reload, never sums days (M15 reuse USD coverage for both currencies; M16 add a combined coverage line)',async()=>{
  let data:unknown={...thirtyDayFixture,spend_coverage:{USD:full30,EGP:partial30}};
  vi.stubGlobal('fetch',vi.fn(async()=>response(data)));await render();
  expectCoverage('USD','30/30','كل الأيام مرصودة (اكتمال مفترض)');expectCoverage('EGP','12/30','أيام ناقصة');
  expect(host.querySelectorAll('[data-spend-coverage]')).toHaveLength(2);expect(host.textContent).not.toContain('42/60');
  data={...thirtyDayFixture,spend_coverage:{USD:partial30,EGP:full30}};await click('تحديث المؤشرات');
  expectCoverage('USD','12/30','أيام ناقصة');expectCoverage('EGP','30/30','كل الأيام مرصودة (اكتمال مفترض)');
  expect(host.querySelectorAll('[data-spend-coverage]')).toHaveLength(2);expect(host.textContent).not.toContain('42/60');
});
it('never changes a displayed metric when coverage changes (M17 gate available metrics on coverage)',async()=>{
  let data:unknown=thirtyDayFixture;
  vi.stubGlobal('fetch',vi.fn(async()=>response(data)));await render();
  const displayed=()=>[...host.querySelectorAll('[data-metric] .decision-value, .decision-trials .decision-value')].map(v=>[v.closest('[data-currency]')?.getAttribute('data-currency'),v.closest('[data-metric]')?.getAttribute('data-metric'),v.textContent]);
  const before=displayed();expect(before).toHaveLength(17);expect(value('USD','roas')).toBe('1.50x');expect(value('EGP','roi')).toBe('0.00%');expect(value('EGP','roas')).toBe('غير متاح');
  for(const spend_coverage of [{USD:full30,EGP:partial30},{USD:zero30,EGP:full30},{USD:{...full30,reason_code:'missing_source'},EGP:null}]){
    data={...thirtyDayFixture,spend_coverage};await click('تحديث المؤشرات');expect(displayed()).toEqual(before);
  }
});
