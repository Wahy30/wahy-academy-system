import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { Me, Role } from '../api';
import { ROLE_GRANTS } from '../../contracts/permissions';
import { menuItem } from './shell-nav';
const makeMe=(role:Role,id='fictional-user'):Me=>({user:{id,name:'موظف تجريبي',username:'fictional',role,totp_enabled:true,mfa_required:false},permissions:Object.keys(ROLE_GRANTS[role])});
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status});
describe('Teachers navigation and session boundary',()=>{
  let root:Root,host:HTMLDivElement,current:Me,transport:ReturnType<typeof vi.fn<(url:string,init?:RequestInit)=>Promise<Response>>>;
  beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);current=makeMe('owner');
    transport=vi.fn(async(url:string,_init?:RequestInit):Promise<Response>=>{
      if(url==='/api/auth/me')return response(current);
      if(url.startsWith('/api/settings/labels/'))return response({labels:[]});
      if(url==='/api/teachers')return response({teachers:[{id:'fictional-teacher',user_id:null,name:'مدرس تجريبي خاص',gender:'male',subjects:[],languages:[],max_weekly_minutes:600,active:true,updated_at:'2026-11-25T12:00:00.000Z'}]});
      return response({error:{code:'not_found'}},404);
    });vi.stubGlobal('fetch',transport);
  });
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });
  const render=async()=>{await act(async()=>root.render(<App/>));};
  const nav=()=>menuItem(host,'المدرسين',act);
  async function open(){const b=await nav();expect(b).toBeDefined();await act(async()=>b!.click());}
  async function focus(){await act(async()=>{window.dispatchEvent(new Event('focus'));});}
  it('hides_teachers_menu_without_read_permission',async()=>{current=makeMe('marketing');await render();expect(await nav()).toBeUndefined();expect(transport.mock.calls.some(c=>c[0].startsWith('/api/teachers'))).toBe(false);});
  it('blocks_teachers_page_after_permission_revocation',async()=>{await render();await open();expect(host.textContent).toContain('مدرس تجريبي خاص');transport.mockClear();current=makeMe('marketing');await focus();expect(host.querySelector('main')?.textContent).toContain('الصفحة مش متاحة لحسابك');expect(host.textContent).not.toContain('مدرس تجريبي خاص');expect(transport.mock.calls.some(c=>c[0].startsWith('/api/teachers'))).toBe(false);});
  it('clears_teacher_data_when_session_user_changes',async()=>{await render();await open();expect(host.textContent).toContain('مدرس تجريبي خاص');current=makeMe('owner','fictional-other-user');await focus();expect(host.textContent).not.toContain('مدرس تجريبي خاص');expect(host.querySelector('main')?.textContent).toContain('اختر القسم');});
});
