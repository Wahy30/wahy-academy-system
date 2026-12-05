import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { App } from '../App';
import { canOpenPage } from '../access';
import type { Me,Role } from '../api';
import { Reports } from '../../modules/reports/ui/Reports';
import { loadFunnel,loadHours,loadStopReasons,validRange,validMonth } from '../../modules/reports/ui/client';
import { numberText } from '../../modules/reports/ui/ReportComponents';
import { menuItem } from './shell-nav';
const me=(role:Role,permissions=['reports.read','account.self']):Me=>({user:{id:'fictional-'+role,name:'تجريبي',username:'fake',role,totp_enabled:true,mfa_required:true},permissions});
const meta={source:'system',timezone:'Africa/Cairo',status:'Partial Task 10 — UNREVIEWED'};
const sample={count:7,small_sample:true};
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const reportCalls=(f:{mock:{calls:readonly (readonly unknown[])[]}})=>f.mock.calls.filter(c=>String(c[0]).startsWith('/api/reports/'));
function backend(url:string){
  const u=new URL(url,'https://fictional.invalid'),month=u.searchParams.get('month')??'2026-11',from=u.searchParams.get('from'),to=u.searchParams.get('to');
  if(u.pathname==='/api/reports/funnel')return response({...meta,basis:u.searchParams.get('basis')==='first_conversation'?'first_conversation':'event_date',from,to,to_exclusive:true,cohort_size:9,conversion_percent:50,entered:{qualified:7},converted:7,samples:{entered:{qualified:sample,active:{count:0,small_sample:true}},converted:sample,cohort:sample},agreed_amount:9999999,teacher_notes:'FICTIONAL_PRIVATE'});
  if(u.pathname==='/api/reports/hours')return response({...meta,month,opening_hours:12,closing_hours:0,hours_churn_percent:null,students_active_start:7,student_churn_percent:0,samples:{opening_students:sample,hours_churn:sample},payroll:9999999});
  if(u.pathname==='/api/reports/stop-reasons'){const [y,m]=month.split('-').map(Number);return response({...meta,month,previous_month:m===1?(y-1)+'-12':y+'-'+String(m-1).padStart(2,'0'),samples:{current:sample,previous:sample},reasons:[{stop_reason_key:'other',count:7,hours:12,previous_count:8,previous_hours:15,count_delta:-1,hours_delta:-3,small_sample:true,previous_small_sample:true}]});}
  if(u.pathname.startsWith('/api/settings/labels/'))return response({labels:[{key:'qualified',label:'مؤهل تجريبي',default_label:'مؤهل',customized:true},{key:'other',label:'سبب تجريبي',default_label:'أخرى',customized:true}]});
  return response({error:{code:'not_found'}},404);
}
describe('reports dashboard pilot',()=>{
  let host:HTMLDivElement,root:Root;
  beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);});
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
  it.each(['sales','coordinator','teacher'] as const)('denies %s nav, component and adapter, even with supplied permission',async role=>{
    const actor=me(role),fetch=vi.fn(async(url:string)=>url==='/api/auth/me'?response(actor):backend(url));vi.stubGlobal('fetch',fetch);
    expect(canOpenPage(actor,'reports')).toBe(false);await act(async()=>root.render(<App/>));expect(await menuItem(host,'التقارير',act,'reports')).toBeUndefined();
    await act(async()=>root.render(<Reports me={actor}/>));expect(host.textContent).toContain('الصفحة مش متاحة');const signal=new AbortController().signal;await expect(loadFunnel(actor,'2026-11-01','2026-12-01',signal)).rejects.toMatchObject({status:403});await expect(loadHours(actor,'2026-11',signal)).rejects.toMatchObject({status:403});await expect(loadStopReasons(actor,'2026-11',signal)).rejects.toMatchObject({status:403});expect(reportCalls(fetch)).toHaveLength(0);
  });
  it.each(['owner','admin','marketing'] as const)('allows %s only with reports.read',role=>{expect(canOpenPage(me(role),'reports')).toBe(true);expect(canOpenPage(me(role,[]),'reports')).toBe(false);});
  it('marketing navigation uses only aggregate report endpoints and ignores extra financial/private fields',async()=>{
    const actor=me('marketing'),fetch=vi.fn(async(url:string)=>url==='/api/auth/me'?response(actor):backend(url));vi.stubGlobal('fetch',fetch);await act(async()=>root.render(<App/>));
    const click=async(label:string)=>{const b=await menuItem(host,label,act);expect(b).toBeDefined();await act(async()=>b!.click());};
    await menuItem(host,'التقارير',act,'reports').then(async b=>{expect(b).toBeDefined();await act(async()=>b!.click());});expect(host.textContent).toContain('مؤهل تجريبي');expect(host.textContent).toContain('عينة صغيرة');expect(host.textContent).not.toContain('FICTIONAL_PRIVATE');
    await click('الساعات والنمو');expect(host.textContent).toContain('غير متاح');expect(host.textContent).not.toContain(numberText(9999999));
    await click('أسباب التوقف');expect(host.querySelector('.reports-desktop-reasons table')).not.toBeNull();expect(host.querySelector('.reports-mobile-reasons .reports-reason-card')?.textContent).toContain('سبب تجريبي');
    expect(reportCalls(fetch).map(c=>new URL(String(c[0]),'https://fictional.invalid').pathname)).toEqual(['/api/reports/funnel','/api/reports/hours','/api/reports/stop-reasons']);
    expect(fetch.mock.calls.every(([url])=>url==='/api/auth/me'||url.startsWith('/api/reports/')||url.startsWith('/api/settings/labels/')||url==='/api/settings/academy')).toBe(true);
  });
  it('cxn39: marketing ads tab consumes /reports/marketing-ads (never /reports/ads) and shows ad-only metrics with small-sample hiding',async()=>{
    const actor=me('marketing'),cnt=(v:number|null,s=false)=>({value:v,small_sample:s}),met=(v:number|null,s=false,reason:string|null=null)=>({value:v,small_sample:s,reason});
    const row={campaign_id:'C1',name:'حملة تجريبية',spend:{native_minor:5000,currency:'USD',usd_minor:5000},counts:{conversations:cnt(30),qualified:cnt(12),trials_booked:cnt(null,true),trials_attended:cnt(null,true),paid_families:cnt(11)},metrics:{cost_per_conversation:met(167),cost_per_qualified_lead:met(417),cost_per_trial_booked:met(null,true),cost_per_trial_attended:met(null,true),cost_per_paying_family_ads_only:met(455),roas_first_month:met(2.5)}};
    const fetch=vi.fn(async(url:string)=>{
      if(url==='/api/auth/me')return response(actor);
      const u=new URL(url,'https://fictional.invalid');
      if(u.pathname==='/api/reports/marketing-ads')return response({month:u.searchParams.get('month'),closed:true,k:10,rows:[row],total:{...row,campaign_id:null,name:null,metrics:{...row.metrics,hours_added_per_dollar:met(0.5)}},note:'x'});
      return backend(url);
    });
    vi.stubGlobal('fetch',fetch);await act(async()=>root.render(<Reports me={actor} initialTab="ads"/>));
    const paths=reportCalls(fetch).map(c=>new URL(String(c[0]),'https://fictional.invalid').pathname);
    expect(paths).toContain('/api/reports/marketing-ads');expect(paths).not.toContain('/api/reports/ads');
    expect(host.textContent).toContain('حملة تجريبية');expect(host.textContent).toContain('عينة صغيرة');expect(host.textContent).toContain('$1.67');
    expect(host.textContent).not.toContain('CAC');
  });
  it.each([true,false])('renders all Arabic stage labels with catalog available=%s',async available=>{
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>!available&&url.startsWith('/api/settings/labels/')?response({error:{code:'internal'}},500):backend(url)));
    // قرار 4 Dec 2026: الأساس الافتراضي بقى «أول محادثة»، والتست ده عن تسميات المراحل فأساسه صريح «بتاريخ الحدث».
    await act(async()=>root.render(<Reports me={me('marketing')} initialBasis="event_date"/>));
    const tab=host.querySelector('.reports-tabs button[aria-pressed=true]');expect(tab?.textContent).toBe('مراحل التحويل');
    const labels=Array.from(host.querySelectorAll('.reports-bar-header > span:first-child')).map(el=>el.textContent);
    expect(labels).toEqual(['محادثة جديدة',available?'مؤهل تجريبي':'عميل مؤهل','تجربة محجوزة','تجربة حضرت','عرض اتقدم','مشترك (مستني الدفع)','مدفوع','مستمر','خسارة','غير مؤهل']);
    expect(host.textContent).not.toContain('أسماء المراحل غير متاحة');
  });
  it('preserves explicit zero, distinguishes missing and never formats negative zero',async()=>{
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>backend(url)));const signal=new AbortController().signal,actor=me('owner'),f=await loadFunnel(actor,'2026-11-01','2026-12-01',signal),h=await loadHours(actor,'2026-11',signal);
    expect(f.entered.active).toBe(0);expect(f.entered.paid).toBeNull();expect(h.metrics.closing_hours).toBe(0);expect(h.metrics.added_hours).toBeNull();expect(h.metrics.hours_churn_percent).toBeNull();expect(h.metrics.student_churn_percent).toBe(0);expect(numberText(null)).toBe('غير متاح');expect(numberText(-0)).toBe(numberText(0));expect(numberText(-.001,true)).toBe(numberText(0));
    expect(validRange('2026-11-01','2026-12-02')).toBe(true);expect(validRange('2026-11-01','2026-12-03')).toBe(false);expect(validRange('2026-02-30','2026-03-02')).toBe(false);expect(validMonth('2026-13')).toBe(false);
  });
  it('Gemini 171: an unavailable funnel summary shows one honest notice, not a wall of «غير متاح» cells',async()=>{
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
      if(url.startsWith('/api/reports/funnel')){const u=new URL(url,'https://fictional.invalid');return response({...meta,basis:u.searchParams.get('basis')==='first_conversation'?'first_conversation':'event_date',from:u.searchParams.get('from'),to:u.searchParams.get('to'),to_exclusive:true,entered:null,converted:null,summary_status:'unavailable',samples:{entered:{qualified:null},converted:null},converted_note:'x',entered_note:'x'});}
      return backend(url);
    }));
    await act(async()=>root.render(<Reports me={me('owner')}/>));
    expect(host.textContent).toContain('ملخص الفترة دي لسه بيتحسب');
    expect(host.querySelectorAll('.reports-metric')).toHaveLength(0);
    expect(host.querySelectorAll('.reports-bar-row')).toHaveLength(0);
    expect(host.textContent).not.toContain('حجم العينة');
  });
  it('shows loading and safe error without raw server text',async()=>{
    let finish:(r:Response)=>void=()=>{};const deferred=new Promise<Response>(r=>{finish=r;});vi.stubGlobal('fetch',vi.fn(async(url:string)=>url.startsWith('/api/reports/')?deferred:backend(url)));
    await act(async()=>root.render(<Reports me={me('owner')}/>));expect(host.textContent).toContain('جاري التحميل');await act(async()=>finish(response({error:{code:'internal',message:'FICTIONAL_SECRET'}},500)));expect(host.textContent).toContain('تعذر تحميل التقرير');expect(host.textContent).not.toContain('FICTIONAL_SECRET');
  });
  it('shows empty reason report without making a synthetic row',async()=>{
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>{if(!url.startsWith('/api/reports/stop-reasons'))return backend(url);const month=new URL(url,'https://fictional.invalid').searchParams.get('month')!,[y,m]=month.split('-').map(Number);return response({...meta,month,previous_month:m===1?(y-1)+'-12':y+'-'+String(m-1).padStart(2,'0'),reasons:[],samples:{current:{count:0,small_sample:true},previous:{count:0,small_sample:true}}});}));
    await act(async()=>root.render(<Reports me={me('owner')}/>));const b=(await menuItem(host,'أسباب التوقف',act))!;await act(async()=>b.click());expect(host.textContent).toContain('لا توجد أسباب توقف مسجلة');expect(host.querySelector('.reports-reason-card')).toBeNull();
  });
  it('revoking marketing scope hides page and drops pending data',async()=>{
    let actor=me('marketing'),finish:(r:Response)=>void=()=>{};const pending=new Promise<Response>(r=>{finish=r;});const fetch=vi.fn(async(url:string,init?:RequestInit)=>url==='/api/auth/me'?response(actor):url.startsWith('/api/reports/')?pending:backend(url));vi.stubGlobal('fetch',fetch);
    await act(async()=>root.render(<App/>));const b=(await menuItem(host,'التقارير',act,'reports'))!;await act(async()=>b.click());const req=fetch.mock.calls.find(c=>c[0].startsWith('/api/reports/'));expect(req).toBeDefined();actor={...me('sales'),user:{...me('sales').user,id:actor.user.id}};await act(async()=>window.dispatchEvent(new Event('focus')));expect(req?.[1]?.signal?.aborted).toBe(true);await act(async()=>finish(response({...meta,entered:{qualified:987654},converted:987654})));expect(host.textContent).not.toContain(numberText(987654));expect(host.textContent).toContain('الصفحة مش متاحة');
  });
});
