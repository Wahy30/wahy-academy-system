import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { Me, Role } from '../api';
import { ROLE_GRANTS } from '../../contracts/permissions';
import { todayInCairo } from '../format';
import { CAIRO_TZ, weekdayOf, zonedToUtc } from '../../shared/time';
import type { Trial } from '../../modules/trials/ui/validation';
import { menuItem } from './shell-nav';
const makeMe=(role:Role,id='fictional-user'):Me=>({user:{id,name:'موظف تجريبي',username:'fictional',role,totp_enabled:true,mfa_required:false},permissions:Object.keys(ROLE_GRANTS[role])});
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status});
const stamp='2026-11-25T09:00:00.000Z',day=todayInCairo(),start=zonedToUtc(day,'12:00',CAIRO_TZ).toISOString(),end=new Date(Date.parse(start)+30*60_000).toISOString();
const trial:Trial={id:'fictional-private-trial',child_id:'fictional-child',family_id:'fictional-family',teacher_id:'fictional-teacher',status:'booked',starts_at:start,ends_at:end,duration_min:30,cairo:{tz:CAIRO_TZ,date:day,weekday:weekdayOf(day),start:'12:00',end:'12:30',end_date:day},client:null,rescheduled_from_id:null,waiting_group_link:true,group_stage:'link_pending',group_link_deadline_at:stamp,group_link_sent_at:null,group_joined_at:null,report:null,offer_sent_at:null,created_at:stamp,updated_at:stamp};
function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};}
describe('Trials navigation and session isolation',()=>{
  let root:Root,host:HTMLDivElement,current:Me,delayed:Promise<Response>|null,fetchMock:ReturnType<typeof vi.fn<(url:string,init?:RequestInit)=>Promise<Response>>>;
  beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);current=makeMe('marketing');delayed=null;
    fetchMock=vi.fn(async(url:string,_init?:RequestInit):Promise<Response>=>{
      if(url==='/api/auth/me')return response(current);
      if(url==='/api/auth/logout')return response({});
      if(url.startsWith('/api/settings/labels/'))return response({labels:[]});
      if(url.startsWith('/api/trials?'))return delayed??response({trials:[trial]});
      return response({error:{code:'not_found'}},404);
    });vi.stubGlobal('fetch',fetchMock);
  });
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });
  const render=async()=>{await act(async()=>root.render(<App/>));};
  const nav=()=>menuItem(host,'التجارب',act);
  async function open(){const b=await nav();expect(b).toBeDefined();await act(async()=>b!.click());}
  async function focus(){await act(async()=>{window.dispatchEvent(new Event('focus'));});}
  it('hides_trials_menu_without_read_permission',async()=>{current.permissions=current.permissions.filter(p=>p!=='trials.read');await render();expect(await nav()).toBeUndefined();expect(fetchMock.mock.calls.some(c=>c[0].startsWith('/api/trials'))).toBe(false);});
  it('blocks_trials_page_after_permission_revocation',async()=>{await render();await open();expect(host.querySelector('[data-id="'+trial.id+'"]')).not.toBeNull();fetchMock.mockClear();current={...current,permissions:current.permissions.filter(p=>p!=='trials.read')};await focus();expect(host.querySelector<HTMLElement>('main')?.textContent).toContain('الصفحة مش متاحة لحسابك');expect(host.textContent).not.toContain(trial.id);expect(fetchMock.mock.calls.some(c=>c[0].startsWith('/api/trials'))).toBe(false);});
  it('clears_trial_data_when_session_user_changes',async()=>{await render();await open();expect(host.querySelector('[data-id="'+trial.id+'"]')).not.toBeNull();current=makeMe('marketing','fictional-other-user');await focus();expect(host.textContent).not.toContain(trial.id);expect(host.querySelector<HTMLElement>('main')?.textContent).toContain('اختر القسم');});
  it('ignores_pending_trial_response_after_logout',async()=>{const slow=deferred<Response>();delayed=slow.promise;await render();await open();const request=fetchMock.mock.calls.find(c=>c[0].startsWith('/api/trials?'));expect(request).toBeDefined();const logout=Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b=>b.textContent==='تسجيل الخروج');expect(logout).toBeDefined();await act(async()=>logout!.click());expect(request?.[1]?.signal?.aborted).toBe(true);await act(async()=>slow.resolve(response({trials:[trial]})));expect(host.textContent).not.toContain(trial.id);expect(await nav()).toBeUndefined();});
});
