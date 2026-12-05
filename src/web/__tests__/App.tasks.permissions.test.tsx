// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { canOpenPage } from '../access';
import type { Me } from '../api';
import { me, response, deferred, without, own, stamp, family } from '../../modules/subscriptions/ui/__tests__/fixtures';
import { expectArabicControlNames } from './arabic-control-names';
import type { TaskView } from '../../modules/tasks/ui/client';
import { menuItem, openPage } from './shell-nav';

const id='01ARZ3NDEKTSV4RRFFQ69G5FAV',second='01ARZ3NDEKTSV4RRFFQ69G5FAW',familyId='01ARZ3NDEKTSV4RRFFQ69G5FAX',teacherId='01ARZ3NDEKTSV4RRFFQ69G5FAY';
const due='2027-01-15T12:00:00.000Z',cursor=due+'|'+id;
const task:TaskView={id,scope:'family',family_id:familyId,teacher_id:null,subscription_id:null,type_key:'followup',due_at:due,assignee_id:'fictional-user',status:'open',version:1};
const actions=['إتمام المهمة','إعادة الجدولة','تغيير المسؤول'];
const familyFixture={...family,id:familyId,source_key:'website',stage_key:'new_conversation',priority:null,next_step:'متابعة تجريبية',next_step_at:stamp,timezone:null,updated_at:stamp,primary_phone:null,out_of_market:false,contact_opt_out:false,email:null,country:null,state_city:null,language:null,notes:null,timezone_source:'manual',anonymized_at:null,merged_into_id:null,deleted_at:null};

describe('task workspace permissions, requests and session fences',()=>{
  let host:HTMLDivElement,root:Root,current:Me,row:TaskView;
  let detailDelay:Promise<Response>|null,writeDelay:Promise<Response>|null,writeError:number|null,badAck:boolean;
  let transport:ReturnType<typeof vi.fn<(url:string,init?:RequestInit)=>Promise<Response>>>;
  const button=(label:string)=>Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b=>b.textContent===label);
  const nav=()=>menuItem(host,'المهام',act);
  const render=async()=>{await act(async()=>root.render(<App/>));};
  const focus=async()=>{await act(async()=>window.dispatchEvent(new Event('focus')));};
  const click=async(label:string)=>{const b=button(label)??await openPage(host,label,act);expect(b).toBeDefined();expect(b!.disabled).toBe(false);await act(async()=>b!.click());};
  const reads=()=>transport.mock.calls.filter(([url,init])=>url.startsWith('/api/tasks')&&init?.method==='GET');
  const writes=()=>transport.mock.calls.filter(([url,init])=>url.startsWith('/api/tasks')&&init?.method==='POST');
  const bodyAt=(index:number)=>JSON.parse(String(writes()[index]![1]?.body));
  const openList=async()=>{await render();await click('المهام');};
  const openDetail=async()=>{await openList();await click('متابعة');};
  const openCreate=async()=>{await openList();await click('مهمة جديدة');};
  async function field(label:string,value:string,tag:'input'|'select'='input'){
    const el=Array.from(host.querySelectorAll('label')).find(l=>l.textContent?.startsWith(label))?.querySelector(tag);
    expect(el).toBeDefined();
    const proto=tag==='select'?HTMLSelectElement.prototype:HTMLInputElement.prototype;
    await act(async()=>{Object.getOwnPropertyDescriptor(proto,'value')!.set!.call(el,value);el!.dispatchEvent(new Event(tag==='select'?'change':'input',{bubbles:true}));});
  }
  const fillSystem=async()=>{await field('نطاق المهمة','system','select');await field('موعد المهمة بتوقيت القاهرة','2027-01-17T15:00');};
  beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
    current=me('owner');row={...task};detailDelay=null;writeDelay=null;writeError=null;badAck=false;
    transport=vi.fn(async(url:string,init?:RequestInit)=>{
      const p=new URL(url,'https://fictional.test'),method=init?.method??'GET';
      if(p.pathname==='/api/auth/me')return response(current);
      if(p.pathname==='/api/auth/logout')return response({});
      if(p.pathname==='/api/users')return response({users:[{id:'fictional-other',name:'موظف تجريبي آخر',role:'coordinator',active:true},{id:'fictional-teacher-user',name:'مدرس تجريبي',role:'teacher',active:true}]});
      if(p.pathname.startsWith('/api/settings/labels/'))return response({labels:[]});
      if(p.pathname==='/api/families')return response({families:[familyFixture],next_cursor:null});
      if(p.pathname==='/api/teachers')return response({teachers:[{...own,id:teacherId}]});
      if(p.pathname==='/api/families/'+familyId&&method==='GET')return response({family:familyFixture,contacts:[],children:[],qualification_answers:[],objections:[]});
      if(p.pathname==='/api/tasks'&&method==='GET'){
        return response({rows:p.searchParams.has('cursor')?[{...row,id:second,type_key:'next_step'}]:[row],next_cursor:p.searchParams.has('cursor')?null:cursor});
      }
      if(p.pathname==='/api/tasks/'+id&&method==='GET')return detailDelay??response({task:{...row,title:'FAKE_PRIVATE_TITLE',dedupe_key:'FAKE_INTERNAL_KEY'}});
      if(p.pathname==='/api/tasks'&&method==='POST'){
        if(writeDelay)return writeDelay;
        if(writeError!==null)return response({error:{code:writeError===409?'conflict':'internal',message:'FAKE_PRIVATE_ERROR'}},writeError);
        const b=JSON.parse(String(init?.body));
        row={...row,id,scope:b.scope,type_key:b.type_key,family_id:b.family_id,teacher_id:b.teacher_id,subscription_id:null,assignee_id:b.assignee_id,due_at:b.due_at,status:'open',version:1};
        return response({task_id:id},201);
      }
      if(p.pathname.startsWith('/api/tasks/'+id+'/')&&method==='POST'){
        if(writeDelay)return writeDelay;
        if(writeError!==null)return response({error:{code:writeError===409?'conflict':'internal',message:'FAKE_PRIVATE_ERROR'}},writeError);
        const b=JSON.parse(String(init?.body));
        if(b.expected_version!==row.version)return response({error:{code:'conflict'}},409);
        if(p.pathname.endsWith('/complete'))row={...row,status:'done',version:row.version+1};
        else if(p.pathname.endsWith('/assign'))row={...row,assignee_id:b.assignee_id,version:row.version+1};
        else if(p.pathname.endsWith('/reschedule'))row={...row,due_at:b.due_at,version:row.version+1};
        else return response({error:{code:'not_found'}},404);
        return response({task_id:badAck?second:id});
      }
      return response({error:{code:'not_found'}},404);
    });
    vi.stubGlobal('fetch',transport);
  });
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});

  it('only supported read roles get navigation, even with out-of-role injected permission',async()=>{
    await render();
    for(const role of ['owner','admin','sales','coordinator','marketing','teacher'] as const){
      current=me(role);
      if(role==='marketing'||role==='teacher')current.permissions.push('tasks.read');
      const before=reads().length;
      await focus();expect(Boolean(await nav())).toBe(!['marketing','teacher'].includes(role));
      // Only the home dashboard counter may read tasks, and only for roles that can open the task page.
      if(role==='marketing'||role==='teacher')expect(reads().length).toBe(before);
      for(const c of reads().slice(before))expect(String(c[0])).toMatch(/\/api\/tasks\?status=open&limit=30$/);
    }
  });
  it('fails closed when a required read dependency is missing',()=>{
    for(const permission of ['tasks.read','families.read','teachers.read','subscriptions.read']){
      expect(canOpenPage(without(me(),permission),'tasks')).toBe(false);
    }
  });
  it('lists, pages, filters and opens details without exposing raw fields',async()=>{
    await openList();expectArabicControlNames(host,2);
    expect(host.querySelector('table[aria-label="قائمة المهام"]')).not.toBeNull();
    await click('التالية');
    expect(new URL(reads().at(-1)![0],'https://fictional.test').searchParams.get('cursor')).toBe(cursor);
    expect(host.textContent).toContain('الخطوة الجاية');
    await click('السابقة');await field('حالة المهمة','all','select');
    expect(new URL(reads().at(-1)![0],'https://fictional.test').searchParams.get('status')).toBe('all');
    await click('متابعة');
    expect(host.textContent).toContain('تفاصيل المهمة');
    const cadence=host.querySelector('[aria-label="دورة المتابعة المرجعية"]');
    expect(cadence).not.toBeNull();
    for(const day of ['1','3','7','14','30'])expect(cadence?.textContent).toContain(day);
    expect(cadence?.textContent).toContain('مش متاح');
    expect(host.textContent).not.toMatch(/FAKE_PRIVATE|FAKE_INTERNAL/);
    expect(writes()).toHaveLength(0);
    await click('رجوع للمهام');expect(host.querySelector('table')).not.toBeNull();
  });
  it('Gemini 150: the list and the detail show the family name, with honest fallbacks',async()=>{
    row={...task,family_name:'أسرة أحمد التجريبية'};
    await openList();
    expect(Array.from(host.querySelectorAll('th')).map(x=>x.textContent)).toContain('الأسرة');
    expect(host.textContent).toContain('أسرة أحمد التجريبية');
    await click('متابعة');
    expect(host.textContent).toContain('أسرة أحمد التجريبية');
    await click('رجوع للمهام');
    row={...task,family_name:null};
    await act(async()=>button('تحديث المهام')!.click());
    expect(host.textContent).toContain('أسرة بدون اسم');
    row={...task,scope:'teacher',family_id:null,teacher_id:teacherId,family_name:null};
    await act(async()=>button('تحديث المهام')!.click());
    expect(host.textContent).toContain('مش مرتبطة بأسرة');
    // Dot 28: نفس البدائل في فتح التفاصيل نفسه، مش القائمة بس.
    await click('متابعة');
    expect(host.textContent).toContain('مش مرتبطة بأسرة');
    expect(button('فتح ملف الأسرة')).toBeUndefined();
    await click('رجوع للمهام');
    row={...task,family_name:null};
    await act(async()=>button('تحديث المهام')!.click());
    await click('متابعة');
    expect(host.textContent).toContain('أسرة بدون اسم');
    await click('رجوع للمهام');
    row={...task,scope:'system',family_id:null,teacher_id:null,family_name:null};
    await act(async()=>button('تحديث المهام')!.click());
    expect(host.textContent).toContain('مش مرتبطة بأسرة');
    await click('متابعة');
    expect(host.textContent).toContain('مش مرتبطة بأسرة');
  });
  it.each(['sales','coordinator'] as const)('read-only %s cannot see create or update controls',async(role)=>{
    current=me(role);current.permissions.push('tasks.write');
    await openList();expect(button('مهمة جديدة')).toBeUndefined();
    await click('متابعة');for(const action of actions)expect(button(action)).toBeUndefined();
    expect(writes()).toHaveLength(0);
  });
  it('hides write controls when an owner lacks tasks.write',async()=>{
    current=without(me(),'tasks.write');await openList();
    expect(button('مهمة جديدة')).toBeUndefined();await click('متابعة');
    for(const action of actions)expect(button(action)).toBeUndefined();
  });
  it.each(['owner','admin'] as const)('%s can create a system task with the exact Slice 1 body',async(role)=>{
    current=me(role);await openCreate();expectArabicControlNames(host,4);
    expect(button('إنشاء المهمة')?.disabled).toBe(true);
    await fillSystem();await click('إنشاء المهمة');
    expect(writes()).toHaveLength(1);expect(writes()[0]![0]).toBe('/api/tasks');
    expect(bodyAt(0)).toEqual({idempotency_key:expect.stringMatching(/^[0-9a-f-]{36}$/i),scope:'system',type_key:'next_step',family_id:null,teacher_id:null,assignee_id:current.user.id,due_at:'2027-01-17T13:00:00.000Z'});
    expect(host.textContent).toContain('تفاصيل المهمة');
    expect(host.textContent).not.toContain('فتح ملف الأسرة');
  });
  it('creates a family followup through the existing family directory',async()=>{
    await openCreate();await field('نوع المهمة','followup','select');
    await field('اختيار الأسرة',familyId,'select');
    await field('موعد المهمة بتوقيت القاهرة','2027-01-17T15:00');
    await click('إنشاء المهمة');
    expect(bodyAt(0)).toMatchObject({scope:'family',type_key:'followup',family_id:familyId,teacher_id:null});
    expect(writes()).toHaveLength(1);
    expect(host.textContent).toContain('دورة المتابعة المرجعية');
  });
  it('creates a teacher task without retaining a family reference',async()=>{
    await openCreate();await field('اختيار الأسرة',familyId,'select');
    await field('نطاق المهمة','teacher','select');
    expect(host.querySelector('select option[value="followup"]')).toBeNull();
    await field('اختيار المدرس',teacherId,'select');
    await field('موعد المهمة بتوقيت القاهرة','2027-01-17T15:00');
    await click('إنشاء المهمة');
    expect(bodyAt(0)).toMatchObject({scope:'teacher',type_key:'next_step',family_id:null,teacher_id:teacherId});
    expect(writes()).toHaveLength(1);
  });
  it('blocks creation with a malformed reference or missing date',async()=>{
    await openCreate();
    await field('مرجع الأسرة','not-a-valid-id');
    await field('موعد المهمة بتوقيت القاهرة','2027-01-17T15:00');
    expect(button('إنشاء المهمة')?.disabled).toBe(true);
    await field('مرجع الأسرة',familyId);
    await field('موعد المهمة بتوقيت القاهرة','');
    expect(button('إنشاء المهمة')?.disabled).toBe(true);
    expect(writes()).toHaveLength(0);
  });
  it('reuses the same create body and UUID after uncertain delivery and explicit review',async()=>{
    await openCreate();await fillSystem();writeError=500;
    await click('إنشاء المهمة');
    expect(host.textContent).toContain('نتيجة العملية غير مؤكدة');
    expect(host.textContent).not.toContain('FAKE_PRIVATE_ERROR');
    expect(button('إلغاء الإنشاء')?.disabled).toBe(true);
    expect(button('راجعت القائمة، إعادة نفس الطلب')).toBeUndefined();
    await click('مراجعة قائمة المهام');
    writeError=null;await click('راجعت القائمة، إعادة نفس الطلب');
    expect(writes()).toHaveLength(2);expect(bodyAt(1)).toEqual(bodyAt(0));
    expect(host.textContent).toContain('تفاصيل المهمة');
  });
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  it('releases the create form when the reviewed retry gets a definitive error',async()=>{
    await openCreate();await fillSystem();writeError=500;
    await click('إنشاء المهمة');await click('مراجعة قائمة المهام');
    writeError=409;await click('راجعت القائمة، إعادة نفس الطلب');
    expect(writes()).toHaveLength(2);
    expect(host.textContent).not.toContain('مراجعة طلب الإنشاء');
    expect(button('إلغاء الإنشاء')?.disabled).toBe(false);
    expect(button('إنشاء المهمة')?.disabled).toBe(false);
  });
  it('blocks duplicate creation while the request is pending',async()=>{
    await openCreate();await fillSystem();
    const slow=deferred<Response>();writeDelay=slow.promise;
    const submit=button('إنشاء المهمة')!;
    await act(async()=>{submit.click();submit.click();});
    expect(writes()).toHaveLength(1);
    expect(button('إلغاء الإنشاء')?.disabled).toBe(true);
    await act(async()=>slow.resolve(response({task_id:id},201)));
    expect(writes()).toHaveLength(1);expect(host.textContent).toContain('تفاصيل المهمة');
  });
  it.each(['owner','admin'] as const)('%s can complete only after confirmation and gets a refreshed closed task',async(role)=>{
    current=me(role);await openDetail();
    for(const action of actions)expect(button(action)).toBeDefined();
    await click('إتمام المهمة');expect(writes()).toHaveLength(0);
    await click('تأكيد الإتمام');
    expect(writes()).toHaveLength(1);
    expect(writes()[0]![0]).toBe('/api/tasks/'+id+'/complete');
    expect(bodyAt(0)).toEqual({expected_version:1,idempotency_key:expect.stringMatching(/^[0-9a-f-]{36}$/i)});
    expect(host.textContent).toContain('مكتملة');
    for(const action of actions)expect(button(action)).toBeUndefined();
  });
  it('assigns through the existing account-reference flow without giving admin users.manage',async()=>{
    current=me('admin');await openDetail();await click('تغيير المسؤول');expectArabicControlNames(host,1);
    expect(transport.mock.calls.some(([url])=>url==='/api/users')).toBe(false);
    await field('مرجع حساب المسؤول','fictional-other');await click('حفظ التعديل');
    expect(writes()[0]![0]).toBe('/api/tasks/'+id+'/assign');
    expect(bodyAt(0)).toMatchObject({expected_version:1,assignee_id:'fictional-other'});
    expect(row.version).toBe(2);
  });
  it('loads the existing directory only for an authorized owner and excludes teacher accounts',async()=>{
    await openDetail();expect(transport.mock.calls.some(([url])=>url==='/api/users')).toBe(false);
    await click('تغيير المسؤول');
    expect(transport.mock.calls.some(([url])=>url==='/api/users')).toBe(true);
    expect(host.querySelector('option[value="fictional-other"]')).not.toBeNull();
    expect(host.querySelector('option[value="fictional-teacher-user"]')).toBeNull();
  });
  it('reschedules a Cairo datetime as canonical UTC with the current version',async()=>{
    await openDetail();await click('إعادة الجدولة');expectArabicControlNames(host,1);
    expect(button('حفظ التعديل')?.disabled).toBe(true);
    await field('الموعد الجديد بتوقيت القاهرة','2027-01-17T15:00');
    await click('حفظ التعديل');
    expect(writes()[0]![0]).toBe('/api/tasks/'+id+'/reschedule');
    expect(bodyAt(0)).toMatchObject({expected_version:1,due_at:'2027-01-17T13:00:00.000Z'});
    expect(row.version).toBe(2);
  });
  it('blocks duplicate completion while a write is in flight',async()=>{
    await openDetail();const slow=deferred<Response>();writeDelay=slow.promise;
    await click('إتمام المهمة');
    const confirm=button('تأكيد الإتمام')!;
    await act(async()=>{confirm.click();confirm.click();});
    expect(writes()).toHaveLength(1);expect(button('جاري الحفظ…')?.disabled).toBe(true);
    row={...row,status:'done',version:2};
    await act(async()=>slow.resolve(response({task_id:id})));
    expect(host.textContent).toContain('مكتملة');expect(writes()).toHaveLength(1);
  });
  it('refreshes on conflict and the next submission uses the latest version',async()=>{
    await openDetail();await click('إتمام المهمة');row={...row,version:2};
    await click('تأكيد الإتمام');
    expect(host.textContent).toContain('البيانات اتغيّرت');
    await click('إتمام المهمة');await click('تأكيد الإتمام');
    expect(writes()).toHaveLength(2);
    expect([bodyAt(0).expected_version,bodyAt(1).expected_version]).toEqual([1,2]);
    expect(bodyAt(0).idempotency_key).not.toBe(bodyAt(1).idempotency_key);
  });
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  it('shows a rejected edit as an alert, not as a saved note',async()=>{
    await openDetail();await click('إتمام المهمة');row={...row,version:2};
    await click('تأكيد الإتمام');
    const alert=host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('البيانات اتغيّرت');
    expect(host.querySelector('p.note[role="status"]')).toBeNull();
  });
  it('requires a fresh read and explicit review following an uncertain mutation',async()=>{
    await openDetail();writeError=500;
    await click('إتمام المهمة');await click('تأكيد الإتمام');
    expect(host.textContent).toContain('نتيجة العملية غير مؤكدة');
    expect(host.textContent).not.toContain('FAKE_PRIVATE_ERROR');
    expect(button('إتمام المهمة')?.disabled).toBe(true);
    expect(button('راجعت البيانات، السماح بالتعديل')).toBeUndefined();
    await click('مراجعة البيانات من السيستم');
    await click('راجعت البيانات، السماح بالتعديل');
    expect(button('إتمام المهمة')?.disabled).toBe(false);
    expect(writes()).toHaveLength(1);
  });
  it('treats a mismatched write acknowledgement as uncertain',async()=>{
    await openDetail();badAck=true;
    await click('إتمام المهمة');await click('تأكيد الإتمام');
    expect(host.textContent).toContain('نتيجة العملية غير مؤكدة');
    expect(host.textContent).not.toContain('اتحفظت المهمة.');
    expect(writes()).toHaveLength(1);
  });
  it('links to the existing family screen instead of creating a parallel opt-out route',async()=>{
    await openDetail();
    expect(host.textContent).toContain('عدم التواصل');
    await click('فتح ملف الأسرة');
    expect(transport.mock.calls.some(([url,init])=>url==='/api/families/'+familyId&&init?.method==='GET')).toBe(true);
    expect(button('عدم التواصل')).toBeDefined();
    expect(writes()).toHaveLength(0);
    expect(transport.mock.calls.some(([url])=>url.includes('/tasks/'+id+'/opt-out'))).toBe(false);
  });
  it('aborts a pending detail read on read permission revocation',async()=>{
    await openList();const slow=deferred<Response>();detailDelay=slow.promise;
    await click('متابعة');const request=reads().at(-1)!;
    current=without(current,'tasks.read');await focus();
    expect(request[1]?.signal?.aborted).toBe(true);expect(await menuItem(host,'المهام',act)).toBeUndefined();
    await act(async()=>slow.resolve(response({task})));
    expect(host.textContent).not.toContain('تفاصيل المهمة');
  });
  it('aborts a pending write when write permission is revoked',async()=>{
    await openDetail();const slow=deferred<Response>();writeDelay=slow.promise;
    await click('إتمام المهمة');await click('تأكيد الإتمام');
    const request=writes()[0]!;
    current=without(current,'tasks.write');await focus();
    expect(request[1]?.signal?.aborted).toBe(true);
    await act(async()=>slow.resolve(response({task_id:id})));
    expect(host.textContent).not.toContain('اتحفظت المهمة.');
    expect(writes()).toHaveLength(1);expect(button('مهمة جديدة')).toBeUndefined();
  });
  it('aborts pending creation when the authenticated user changes',async()=>{
    await openCreate();await fillSystem();const slow=deferred<Response>();writeDelay=slow.promise;
    await click('إنشاء المهمة');const request=writes()[0]!;
    current=me('owner','fictional-other-user');await focus();
    expect(request[1]?.signal?.aborted).toBe(true);
    await act(async()=>slow.resolve(response({task_id:id},201)));
    expect(host.textContent).not.toContain('تفاصيل المهمة');
    expect(writes()).toHaveLength(1);
  });
  it('fails closed on mismatched detail identity and malformed versions',async()=>{
    detailDelay=Promise.resolve(response({task:{...row,id:second}}));await openDetail();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(button('إتمام المهمة')).toBeUndefined();
    detailDelay=Promise.resolve(response({task:{...row,version:undefined}}));
    await click('تحديث التفاصيل');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    for(const action of actions)expect(button(action)).toBeUndefined();
    expect(writes()).toHaveLength(0);
  });
});
