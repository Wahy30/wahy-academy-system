
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { act } from 'react';
import { createRoot,type Root } from 'react-dom/client';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { App } from '../App';
import { MetaConnection } from '../../modules/meta/ui/MetaConnection';
import { ROLE_GRANTS } from '../../contracts/permissions';
import type { Me,Role } from '../api';
import type { MetaConnectionStatus } from '../../contracts/meta-connection';
const path='/api/meta/connection',fake='fictional-access-token',account='1234567890';
const empty:MetaConnectionStatus={configured:false,connection_status:'not_configured',pull_status:'not configured'};
const response=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
const me=(role:Role):Me=>({user:{id:'fictional-user',name:'اسم تجريبي',username:'fictional',role,totp_enabled:true,mfa_required:role==='owner'},permissions:Object.keys(ROLE_GRANTS[role])});
let host:HTMLDivElement,root:Root;
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');host.style.width='390px';document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const button=(label:string)=>[...host.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>('button, a.launcher-link')].find(b=>b.textContent===label)!;
const click=async(label:string)=>{expect(button(label)).toBeDefined();await act(async()=>button(label).click());};
function fill(){const a=host.querySelector<HTMLInputElement>('.meta-connection input[type=text]')!,t=host.querySelector<HTMLInputElement>('.meta-connection input[type=password]')!;a.value=account;t.value=fake;return {a,t};}
it('save, test, refresh, replace and confirmed disconnect; token is write-only',async()=>{
  let state=empty;const requests:Array<{url:string;method:string;body:unknown}>=[];
  const fetcher=vi.fn(async(url:string,init:RequestInit)=>{
    const method=init.method??'GET',body=init.body?JSON.parse(String(init.body)):null;requests.push({url,method,body});
    if(method==='GET')return response(state);
    if(method==='DELETE'){state=empty;return response({configured:false});}
    if(url.endsWith('/test')){state={configured:true,connection_status:'testing',pull_status:'awaiting connection'};return response({configured:true},202);}
    state={configured:true,connection_status:'untested',pull_status:'awaiting connection'};return response({configured:true});
  });vi.stubGlobal('fetch',fetcher);await act(async()=>root.render(<MetaConnection/>));
  const {a,t}=fill();expect(t.type).toBe('password');await click('حفظ الربط');expect(a.value).toBe('');expect(t.value).toBe('');expect(host.textContent).not.toContain(fake);expect(host.innerHTML).not.toContain(fake);
  expect(requests).toContainEqual({url:path,method:'POST',body:{account_id:account,access_token:fake}});expect(button('استبدال بيانات الربط')).toBeDefined();
  await click('اختبار الاتصال');expect(host.textContent).toContain('جاري اختبار الاتصال');expect((button('اختبار الاتصال') as HTMLButtonElement).disabled).toBe(true);
  state={configured:true,connection_status:'connected',pull_status:'ready'};await click('تحديث الحالة');expect(host.textContent).toContain('الاتصال اتختبر');
  fill();await click('استبدال بيانات الربط');expect(host.querySelector<HTMLInputElement>('input[type=password]')!.value).toBe('');
  await click('فصل الربط');expect(requests.some(r=>r.method==='DELETE')).toBe(false);await click('تأكيد الفصل');expect(host.textContent).toContain('مش مربوط');
  expect(requests.filter(r=>r.method==='GET').every(r=>r.body===null)).toBe(true);
});
it('owner settings only; role or permission loss unmounts the credential form',async()=>{
  let actor=me('owner');const fetcher=vi.fn(async(url:string)=>url==='/api/auth/me'?response(actor):url===path?response(empty):response({labels:[]}));vi.stubGlobal('fetch',fetcher);
  await act(async()=>root.render(<App/>));await click('الإعدادات');await click('الربط والتكاملات');await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label="إدارة ربط صرف إعلانات ميتا"]')!.click());expect(host.querySelector('.meta-connection')).not.toBeNull();fill();
  actor=me('admin');fetcher.mockClear();await act(async()=>window.dispatchEvent(new Event('focus')));
  expect(host.querySelector('.meta-connection')).toBeNull();expect(fetcher.mock.calls.some(c=>c[0]===path)).toBe(false);expect(host.innerHTML).not.toContain(fake);
  actor={...me('owner'),permissions:me('owner').permissions.filter(p=>p!=='settings.manage')};fetcher.mockClear();await act(async()=>window.dispatchEvent(new Event('focus')));
  expect(host.querySelector('.meta-connection')).toBeNull();expect(fetcher.mock.calls.some(c=>c[0]===path)).toBe(false);
});
it('safe failure, cleared input, no raw provider error; 390px rules are single column and wrap',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>init.method==='POST'?response({error:{code:'conflict',message:fake}},409):response(empty)));
  await act(async()=>root.render(<MetaConnection/>));fill();await click('حفظ الربط');expect(host.querySelector('[role=alert]')).not.toBeNull();expect(host.textContent).not.toContain(fake);expect(host.querySelector<HTMLInputElement>('input[type=password]')!.value).toBe('');
  expect(host.querySelector('.meta-connection')?.getAttribute('dir')).toBe('rtl');expect(host.querySelector('table')).toBeNull();
  const style=document.createElement('style');style.textContent=readFileSync(new NodeURL('../../modules/meta/ui/metaConnection.css',import.meta.url),'utf8');document.head.append(style);
  try{const rules=[...style.sheet!.cssRules].filter(r=>r.type===1) as CSSStyleRule[];const prop=(s:string,p:string)=>rules.find(r=>r.selectorText.split(',').map(x=>x.trim()).includes(s))?.style.getPropertyValue(p).trim();expect(prop('.meta-connection','overflow-wrap')).toBe('anywhere');expect(prop('.meta-connection-form input','min-width')).toBe('0');expect(prop('.meta-connection-form','grid-template-columns')).toBe('minmax(0,1fr)');const mobile=[...style.sheet!.cssRules].find(r=>r.type===4) as CSSMediaRule;expect(mobile).toBeDefined();expect([...mobile.cssRules].some(r=>r.cssText.includes('.meta-connection-actions')&&r.cssText.includes('minmax(0,1fr)'))).toBe(true);}finally{style.remove();}
});
