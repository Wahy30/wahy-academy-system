import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { me, own, family, stamp, start, side, response, deferred, urlPath } from '../../modules/subscriptions/ui/__tests__/fixtures';
import type { FamilySummary } from '../../modules/families/ui/client';
import type { Trial } from '../../modules/trials/ui/validation';
import { menuItem } from './shell-nav';

const sample:FamilySummary={...family,source_key:'website',stage_key:'new_conversation',priority:null,next_step:'متابعة تجريبية',next_step_at:stamp,timezone:null,updated_at:stamp,primary_phone:'+12025550101',out_of_market:false,contact_opt_out:false,ads_opt_out:false};
const end=new Date(Date.parse(start)+30*60_000).toISOString();
const trial:Trial={id:'fictional-trial',child_id:family.children[0]!.id,family_id:family.id,teacher_id:own.id,status:'booked',starts_at:start,ends_at:end,duration_min:30,cairo:side(start,end),client:null,rescheduled_from_id:null,waiting_group_link:true,group_stage:'link_pending',group_link_deadline_at:stamp,group_link_sent_at:null,group_joined_at:null,report:null,offer_sent_at:null,created_at:stamp,updated_at:stamp};
const cases=[
  {nav:'الأسر',table:'الأسر',path:'/api/families',refresh:'تحديث',empty:{families:[],next_cursor:null},filled:{families:[sample],next_cursor:null}},
  {nav:'التجارب',table:'قائمة التجارب',path:'/api/trials',refresh:'تحديث التجارب',empty:{trials:[]},filled:{trials:[trial]}},
  {nav:'المدرسين',table:'قائمة المدرسين',path:'/api/teachers',refresh:'تحديث البيانات',empty:{teachers:[]},filled:{teachers:[own]}},
] as const;
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
const taskCase={nav:'المهام',table:'قائمة المهام',path:'/api/tasks',refresh:'تحديث المهام',empty:{rows:[],next_cursor:null},filled:{rows:[{id:'01ARZ3NDEKTSV4RRFFQ69G5FAV',scope:'family',family_id:'01ARZ3NDEKTSV4RRFFQ69G5FAX',teacher_id:null,subscription_id:null,type_key:'followup',due_at:stamp,assignee_id:null,status:'open',version:1}],next_cursor:null}} as const;
const RAW='FICTIONAL_PRIVATE_SENTINEL: database connection failed';
const CODE='FICTIONAL_UNKNOWN_CODE';
const emptyText='مفيش بيانات مطابقة للبحث.',loadingText='جاري التحميل…';
let host:HTMLDivElement,root:Root;
beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const main=()=>host.querySelector('main')!;
const table=(label:string)=>Array.from(main().querySelectorAll('table')).find(t=>t.getAttribute('aria-label')===label);
const status=(message:string)=>Array.from(main().querySelectorAll('[role="status"]')).find(e=>e.textContent===message);
const alert=()=>main().querySelector<HTMLElement>('.screen-error[role="alert"]');
function noRaw(){
  expect(host.textContent).not.toContain(RAW);expect(host.textContent).not.toContain(CODE);expect(host.textContent).not.toContain('database connection failed');
}
function checkError(message:string,label:string){
  expect(alert()?.querySelector('p')?.textContent).toBe(message);
  expect(alert()?.textContent).not.toMatch(/[A-Za-z]/);
  expect(status(emptyText)).toBeUndefined();expect(table(label)).toBeUndefined();noRaw();
  const retry=alert()?.querySelector('button');
  expect(retry?.textContent).toBe('تحديث البيانات');expect(retry?.disabled).toBe(false);
  return retry!;
}
function checkEmpty(label:string){
  const e=status(emptyText);expect(e?.classList.contains('hint')).toBe(true);
  expect(alert()).toBeNull();expect(status(loadingText)).toBeUndefined();expect(table(label)).toBeUndefined();noRaw();
}
async function click(button:HTMLButtonElement|undefined|null){
  expect(button).toBeDefined();expect(button).not.toBeNull();expect(button!.disabled).toBe(false);
  await act(async()=>button!.click());
}
// The home dashboard reads counters on mount; only requests made after opening the page count here.
let pageOpened=false;
async function open(nav:string){
  pageOpened=false;
  await act(async()=>root.render(<App/>));
  pageOpened=true;
  await click(await menuItem(host, nav, act));
}
const ordinary=(p:string)=>{
  if(p==='/api/auth/me')return response(me('owner'));
  if(p.startsWith('/api/settings/labels/'))return response({labels:[]});
  if(p==='/api/families')return response({families:[],next_cursor:null});
  if(p==='/api/teachers')return response({teachers:[own]});
  return response({error:{code:'not_found'}},404);
};

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
it.each([...cases,taskCase])('$nav: loading, designed empty state, safe Arabic errors and actual retry recovery',async({nav,table:label,path,refresh,empty,filled})=>{
  const initial=deferred<Response>(),failure=deferred<Response>();
  let reads=0;
  const transport=vi.fn(async(url:string,init?:RequestInit)=>{
    const p=urlPath(url);
    if(p!==path||!pageOpened)return ordinary(p);
    expect(init?.method).toBe('GET');
    switch(++reads){
      case 1:return initial.promise;
      case 2:return failure.promise;
      case 3:return response({error:{code:CODE,message:RAW}},500);
      case 4:throw new Error(RAW);
      default:return response(filled);
    }
  });
  vi.stubGlobal('fetch',transport);
  await open(nav);
  expect(reads).toBe(1);expect(status(loadingText)).toBeDefined();
  expect(status(emptyText)).toBeUndefined();expect(alert()).toBeNull();expect(table(label)).toBeUndefined();
  await act(async()=>initial.resolve(response(empty)));checkEmpty(label);
  await click(Array.from(host.querySelectorAll('button')).find(b=>b.textContent===refresh)); // «تحديث» بقت في شريط التحكم في الكور، مش جوه main
  expect(reads).toBe(2);expect(status(loadingText)).toBeDefined();expect(status(emptyText)).toBeUndefined();
  await act(async()=>failure.resolve(response({error:{code:'forbidden',message:RAW}},403)));
  await click(checkError('حسابك ملوش صلاحية يعمل الإجراء ده. كلّم المالك أو المحاسب المسؤول.',label));
  expect(reads).toBe(3);
  await click(checkError('حصل خطأ مش متوقع. اتأكد إن العملية ما اتسجلتش قبل ما تحاول تاني، ولو بتتكرر كلّم الإدارة.',label));
  expect(reads).toBe(4);
  await click(checkError('حصلت مشكلة في الاتصال. جرّب تاني.',label));
  expect(reads).toBe(5);
  expect(table(label)?.querySelectorAll('tbody tr')).toHaveLength(1);
  expect(alert()).toBeNull();expect(status(emptyText)).toBeUndefined();expect(status(loadingText)).toBeUndefined();noRaw();
  expect(transport.mock.calls.every(([,init])=>init?.method==='GET')).toBe(true);
});

// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
it.each(cases)('$nav: label catalog failure shows safe Arabic error and retries the failed dependency',async({nav,table:label,path,empty})=>{
  let failLabels=true,labelReads=0;
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    const p=urlPath(url);
    if(p.startsWith('/api/settings/labels/')){
      labelReads++;return failLabels?response({error:{code:CODE,message:RAW}},500):response({labels:[]});
    }
    if(p===path)return response(empty);
    return ordinary(p);
  }));
  await open(nav);
  const retry=checkError('حصل خطأ مش متوقع. اتأكد إن العملية ما اتسجلتش قبل ما تحاول تاني، ولو بتتكرر كلّم الإدارة.',label),before=labelReads;
  expect(before).toBeGreaterThan(0);failLabels=false;
  await click(retry);expect(labelReads).toBeGreaterThan(before);checkEmpty(label);
});
