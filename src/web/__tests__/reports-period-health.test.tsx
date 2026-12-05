import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { canOpenPage } from '../access';
import type { Me,Role } from '../api';
import { Reports } from '../../modules/reports/ui/Reports';
import { SystemHealth } from '../../modules/reports/ui/SystemHealth';
import { loadFunnel,loadMonthly,loadSystemHealth,loadWeekly } from '../../modules/reports/ui/client';
const me=(role:Role,permissions=['reports.read','account.self','system.health']):Me=>({user:{id:'fictional-'+role,name:'تجريبي',username:'fake',role,totp_enabled:true,mfa_required:true},permissions});
const meta={source:'system',timezone:'Africa/Cairo'};
const s=(n:number)=>({count:n,small_sample:n<20});
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const funnel=(from:string,to:string,basis='event_date',available=true)=>({...meta,basis,from,to,to_exclusive:true,summary_status:available?'available':'unavailable',entered:available?{new_conversation:30,trial_booked:12,trial_attended:9}:null,converted:available?4:null,samples:{entered:available?{new_conversation:s(30),trial_booked:s(12),trial_attended:s(9)}:{},converted:available?s(4):null,...(basis==='first_conversation'?{cohort:available?s(30):null}:{})},...(basis==='first_conversation'?{cohort_size:available?30:null,conversion_percent:available?13.33:null}:{})});
const ratios={converted_per_attended:{numerator:4,denominator:9,percent:44.44,small_sample:true},converted_per_new_conversation_stage:{numerator:4,denominator:30,percent:13.33,small_sample:false}};
const hours={...meta,month:'2026-10',added_hours:10,stopped_hours:3,closing_hours:50,hours_churn_percent:6,changes_count:2};
const reasons=(month:string,previous:string)=>({...meta,month,previous_month:previous,samples:{current:s(2),previous:s(1)},reasons:[{stop_reason_key:'price',count:2,hours:3,small_sample:true,previous_count:1,previous_hours:1,previous_small_sample:true,count_delta:1,hours_delta:2}]});
const health={...meta,as_of:'2026-11-29T10:00:00.000Z',today:'2026-11-29',cron:{every5m:{status:'ok',at:'2026-11-29T09:58:00.000Z',last_success_at:'2026-11-29T09:58:00.000Z',duration_ms:20,last_success_age_ms:120000,threshold_ms:7200000,stale:false},daily:{status:'stale',at:'2026-11-27T01:00:00.000Z',last_success_at:'2026-11-27T01:00:00.000Z',duration_ms:900,last_success_age_ms:205200000,threshold_ms:93600000,stale:true}},events:{status:'failed',failed_count:2,retryable_failed_count:1,max_attempts:5},jobs:{status:'ok',queued_count:0,running_count:0,failed_count:0,backlog_count:0,backlog_status:'ok',failed_status:'ok'},daily_stats:{status:'ok',window:'current_month_to_date',window_days:29,metrics:[{metric_key:'a',last_stat_date:'2026-11-29',source_current:true,status:'ok'}]},system_alerts:{status:'stale',open_count:3,due_today:2,overdue:1,planned:0,undated:0,due_total:3}};
function backend(url:string){
  const u=new URL(url,'https://fictional.invalid'),q=u.searchParams;
  if(u.pathname==='/api/reports/funnel')return response(funnel(q.get('from')!,q.get('to')!,q.get('basis')??'event_date',q.get('basis')!=='first_conversation'||q.get('from')!=='2026-01-01'));
  if(u.pathname==='/api/reports/weekly')return response({...meta,report:'weekly',as_of:'x',period:{from:'2026-11-22',to:'2026-11-29'},funnel:funnel('2026-11-22','2026-11-29'),event_flow_ratios:ratios});
  if(u.pathname==='/api/reports/monthly'){const month=q.get('month')??'2026-10',[y,m]=month.split('-').map(Number),prev=m===1?(y-1)+'-12':y+'-'+String(m-1).padStart(2,'0'),next=m===12?(y+1)+'-01':y+'-'+String(m+1).padStart(2,'0');
    return response({...meta,report:'monthly',month,previous_month:prev,period:{from:month+'-01',to:next+'-01'},previous_period:{from:prev+'-01',to:month+'-01'},current:{funnel:funnel(month+'-01',next+'-01'),event_flow_ratios:ratios,hours,hours_status:'available'},previous:{funnel:funnel(prev+'-01',month+'-01'),event_flow_ratios:ratios,hours:null,hours_status:'source_limit_exceeded'},stop_reasons:reasons(month,prev),stop_reasons_status:'available'});}
  if(u.pathname==='/api/reports/system-health')return response(health);
  if(u.pathname.startsWith('/api/settings/labels/'))return response({labels:[{key:'price',label:'السعر',default_label:'السعر',customized:false}]});
  return response({error:{code:'not_found'}},404);
}
describe('weekly, monthly and system health screens',()=>{
  let host:HTMLDivElement,root:Root;
  beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);});
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
  const signal=()=>new AbortController().signal;
  it('first-conversation basis sends basis and reads the cohort; an unavailable summary is null, not zero',async()=>{
    const fetch=vi.fn(async(url:string)=>backend(url));vi.stubGlobal('fetch',fetch);
    const f=await loadFunnel(me('owner'),'2026-11-01','2026-11-29',signal(),'first_conversation');
    expect(String(fetch.mock.calls[0]![0])).toContain('basis=first_conversation');expect(f.cohortSize).toBe(30);expect(f.conversionPercent).toBe(13.33);
    const u=await loadFunnel(me('owner'),'2026-01-01','2026-01-31',signal(),'first_conversation');
    expect(u.available).toBe(false);expect(u.converted).toBeNull();expect(u.entered.trial_booked).toBeNull();expect(u.cohortSize).toBeNull();
    const e=await loadFunnel(me('owner'),'2026-11-01','2026-11-29',signal());expect(String(fetch.mock.calls[2]![0])).not.toContain('basis');expect(e.cohortSize).toBeNull();
  });
  it.each(['owner','admin','marketing'] as const)('%s sees weekly and monthly tabs and both load',async role=>{
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>backend(url)));
    await act(async()=>root.render(<Reports me={me(role)}/>));
    const tab=(label:string)=>Array.from(host.querySelectorAll<HTMLButtonElement>('.reports-tabs button')).find(b=>b.textContent===label);
    await act(async()=>tab('التقرير الأسبوعي')!.click());
    // QA 4 Dec 2026: نسبة على عينة صغيرة (small_sample) مبقتش تتعرض كرقم — بتتكتب «عينة صغيرة جداً».
    expect(host.textContent).toContain('عينة صغيرة جداً');expect(host.textContent).not.toContain('44.44');expect(host.textContent).toContain('13.33');
    await act(async()=>tab('تقرير المالك الشهري')!.click());expect(host.textContent).toContain('السعر');expect(host.textContent).toContain('عدد التغييرات');
    const w=await loadWeekly(me(role),signal());expect(w.current.funnel.converted).toBe(4);
    const m=await loadMonthly(me(role),'2026-10',signal());expect(m.current.hours?.changes).toBe(2);expect(m.previous.hours).toBeNull();expect(m.stopReasons?.reasons[0]?.key).toBe('price');
  });
  it('a reports reader outside owner/admin/marketing gets no period tabs and the adapter refuses',async()=>{
    const fetch=vi.fn(async(url:string)=>backend(url));vi.stubGlobal('fetch',fetch);
    await expect(loadWeekly(me('sales'),signal())).rejects.toMatchObject({status:403});await expect(loadMonthly(me('coordinator'),null,signal())).rejects.toMatchObject({status:403});
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(['marketing','sales','coordinator','teacher'] as Role[])('system health is denied to %s in nav, screen and adapter',async role=>{
    const fetch=vi.fn(async(url:string)=>backend(url));vi.stubGlobal('fetch',fetch);
    expect(canOpenPage(me(role),'systemHealth')).toBe(false);await act(async()=>root.render(<SystemHealth me={me(role)}/>));expect(host.textContent).toContain('الصفحة مش متاحة');
    await expect(loadSystemHealth(me(role),signal())).rejects.toMatchObject({status:403});expect(fetch).not.toHaveBeenCalled();
  });
  it.each(['owner','admin'] as const)('%s sees system health statuses with a single GET',async role=>{
    expect(canOpenPage(me(role),'systemHealth')).toBe(true);expect(canOpenPage(me(role,['reports.read']),'systemHealth')).toBe(false);
    const fetch=vi.fn(async(url:string,init?:RequestInit)=>{expect(init?.method??'GET').toBe('GET');return backend(url);});vi.stubGlobal('fetch',fetch);
    await act(async()=>root.render(<SystemHealth me={me(role)}/>));
    expect(host.textContent).toContain('متأخر');expect(host.textContent).toContain('فيه فشل');expect(host.textContent).toContain('سليم');
    expect(fetch.mock.calls.map(c=>new URL(String(c[0]),'https://fictional.invalid').pathname)).toEqual(['/api/reports/system-health']);
  });
});
