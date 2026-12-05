import { act } from 'react';
import { expectArabicControlNames } from '../../../../web/__tests__/arabic-control-names';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_GRANTS } from '../../../../contracts/permissions';
import type { Me, Role } from '../../../../web/api';
import { cairoDateTimeInput } from '../../../../web/format';
import type { Label } from '../../../../web/labels';
import { Families } from '../Families';
import { PanelHost } from '../../../../web/shell/ControlPanel';
import { buildFamilyBody, familyDraft } from '../FamilyForm';
import { childChange, childDraft } from '../FamilyChildren';
import { contactChange, contactDraft, removeContactChange } from '../FamilyContacts';
import { answerChange } from '../FamilyQualification';
import { assignmentAllowed, changeFamily, getFamily, listFamilies, lookupPhone, staffList, type Contact, type Family, type FamilyCard, type FamilyLabels, type Staff } from '../client';

const self='fictional-staff', other='fictional-other-staff', id='fictional-family', stamp='2026-01-01T12:00:00.000Z', phone='+12025550101', hidden='FICTIONAL_PRIVATE_SENTINEL';
const me=(role:Role):Me=>({user:{id:self,name:'موظف تجريبي',username:'fictional',role,totp_enabled:true,mfa_required:false},permissions:Object.keys(ROLE_GRANTS[role])});
const label=(key:string,label:string):Label=>({key,label,default_label:'افتراضي',customized:true});
const labels:FamilyLabels={stages:[label('new_conversation','مرحلة مخصصة تجريبية')],sources:[label('website','مصدر مخصص تجريبي')],qualification_questions:[label('email','سؤال تجريبي')],objections:[label('price','اعتراض تجريبي')],child_levels:[label('beginner','مستوى تجريبي')],child_goals:[label('tajweed','هدف تجريبي')]};
const family=(patch:Partial<Family>={}):Family=>({id,parent_name:'أسرة تجريبية',email:hidden,country:'US',state_city:hidden,language:hidden,notes:hidden,timezone:'America/New_York',timezone_source:'auto',source_key:'website',stage_key:'new_conversation',priority:null,next_step:hidden,next_step_at:stamp,assignee_id:self,out_of_market:false,contact_opt_out:false,ads_opt_out:false,updated_at:stamp,primary_phone:phone,anonymized_at:null,merged_into_id:null,deleted_at:null,...patch});
const contact:Contact={id:'fictional-contact',phone_e164:phone,relation:'father',is_primary:true,has_whatsapp:null,updated_at:stamp};
const card=(patch:Partial<Family>={}):FamilyCard=>({family:family(patch),contacts:[contact],children:[{id:'fictional-child',name:'طفل تجريبي',birth_year:2015,age_at:9,age_recorded_at:stamp,level_key:'beginner',goal_key:'tajweed',teacher_gender_pref:null,notes:hidden,updated_at:stamp}],qualification_answers:[{id:'fictional-answer',question_key:'email',answer:hidden,updated_at:stamp}],objections:[{id:'fictional-objection',objection_key:'price',note:hidden,at:stamp}]});
const staff:Staff[]=[{id:other,name:'موظف تجريبي آخر',role:'sales',active:true},{id:'fictional-inactive',name:'غير فعال',role:'sales',active:false},{id:'fictional-teacher',name:'مدرس تجريبي',role:'teacher',active:true}];
const future=()=>cairoDateTimeInput(new Date(Date.now()+86400000).toISOString());
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
const validDraft=()=>({...familyDraft(me('sales')),parent_name:'اسم تجريبي',source_key:'website',next_step:'متابعة تجريبية',next_step_at:future(),contacts:[{phone,relation:'father',has_whatsapp:'' as const}]});
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const signal=()=>new AbortController().signal;
describe('families sales guards',()=>{
  let root:Root,host:HTMLDivElement,transport:ReturnType<typeof vi.fn>,current:FamilyCard;
  let duplicate:{exists:boolean;family_id:string|null;phone_e164:string},listCursor:string|null;
  beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);
    current=card();duplicate={exists:false,family_id:null,phone_e164:phone};listCursor=null;
    transport=vi.fn(async (url:string,init?:RequestInit)=>{
      const u=new URL(url,'https://example.invalid');
      if(u.pathname.startsWith('/api/settings/labels/')){const key=u.pathname.split('/').at(-1) as keyof FamilyLabels;return response({labels:labels[key]??[]});}
      if(u.pathname==='/api/users')return response({users:staff});
      if(u.pathname==='/api/families/lookup')return response(duplicate);
      if(u.pathname==='/api/families/lost')return response({families:[{...current.family,lost_reason:'assignee_inactive'},{...family({id:'fictional-outside',parent_name:'أسرة خارج النطاق',assignee_id:other}),lost_reason:'next_step_overdue'}]});
      if(u.pathname==='/api/families'&&init?.method==='GET')return u.searchParams.has('cursor')?response({families:[family({id:'fictional-next',parent_name:'أسرة ثانية'})],next_cursor:null,total:2}):response({families:[current.family],next_cursor:listCursor,total:2});
      if(u.pathname==='/api/families/'+id&&init?.method==='GET')return response(current);
      return response({error:{code:'not_found',message:hidden}},404);
    });vi.stubGlobal('fetch',transport);
  });
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();vi.unstubAllGlobals();});
  // شريط التحكم بقى في الكور: البحث والفلاتر والندّافة بتترندر من PanelHost، فالصفحة لوحدها مش كفاية.
  const render=async(role:Role,initialId?:string)=>{await act(async()=>root.render(<PanelHost page="families" args={{}} onNavigate={()=>{}}><Families me={me(role)} initialId={initialId}/></PanelHost>));};
  const button=(name:string)=>[...host.querySelectorAll('button')].find(b=>b.textContent===name);
  const click=async(name:string)=>{const b=button(name);expect(b).toBeDefined();await act(async()=>b!.click());};
  const requests=(method:string,path:string)=>transport.mock.calls.filter(c=>c[1]?.method===method&&new URL(String(c[0]),'https://example.invalid').pathname===path);
  async function input(name:string,value:string){
    const labelEl=[...host.querySelectorAll('label')].find(l=>l.textContent?.startsWith(name));
    const el=labelEl?.querySelector<HTMLInputElement|HTMLSelectElement>('input,select');expect(el).toBeDefined();
    await act(async()=>{
      if(el instanceof HTMLSelectElement){el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));}
      else if(el instanceof HTMLInputElement){Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));}
    });
  }
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  it('names every rendered family list, creation and detail form control in Arabic',async()=>{
    await render('owner');expectArabicControlNames(host,3);
    await click('إضافة أسرة');expectArabicControlNames(host,15);
    await input('المنطقة الزمنية','manual');await click('إضافة رقم آخر');
    expect(host.querySelectorAll('input[type="radio"]')).toHaveLength(2);
    expectArabicControlNames(host,20);
    await click('إلغاء');await click('أسرة تجريبية');
    expectArabicControlNames(host,3);
    await click('تعديل الأسرة');expectArabicControlNames(host,13);
    await click('إضافة رقم');await click('إضافة طفل');
    expectArabicControlNames(host,24);
  });
  it('Gemini 130: a family with no priority shows «غير محددة» in the list, not a dash',async()=>{
    current={...current,family:{...current.family,priority:null}};
    await render('owner');
    const cell=host.querySelector('td[data-label="الأولوية"]');
    expect(cell).not.toBeNull();
    expect(cell!.textContent).toBe('مش محددة');
  });
  it('Gemini 131: the الحالة cell is never empty — no flags says «بدون علامات»',async()=>{
    current={...current,family:{...current.family,contact_opt_out:false,out_of_market:false}};
    await render('owner');
    expect(host.querySelector('td[data-label="الحالة"]')!.textContent).toBe('بدون علامات');
    current={...current,family:{...current.family,contact_opt_out:true,out_of_market:false}};
    await act(async()=>root.unmount());root=createRoot(host);await render('owner');
    const t=host.querySelector('td[data-label="الحالة"]')!.textContent??'';
    expect(t).toContain('عدم التواصل');expect(t).not.toContain('بدون علامات');
  });
  it('does_not_fetch_families_without_read_permission',async()=>{
    await render('teacher');expect(transport).not.toHaveBeenCalled();expect(button('إضافة أسرة')).toBeUndefined();
  });
  it('hides_phone_fields_without_phone_permission',async()=>{
    await render('marketing');expect(host.textContent).not.toContain(phone);expect(host.textContent).not.toContain(hidden);expect(button('بحث بالرقم')).toBeUndefined();
    await click('أسرة تجريبية');expect(host.textContent).toContain('طفل تجريبي');expect(host.textContent).not.toContain(phone);expect(host.textContent).not.toContain(hidden);expect(host.querySelector('input[type="tel"]')).toBeNull();
  });
  it('blocks_phone_lookup_without_permission',async()=>{
    await expect(lookupPhone(me('marketing'),phone,signal())).rejects.toMatchObject({code:'forbidden'});
    await expect(listFamilies(me('marketing'),{stage:'',phone},signal())).rejects.toMatchObject({code:'forbidden'});expect(transport).not.toHaveBeenCalled();
  });
  it('hides_mutation_actions_for_read_only_coordinator',async()=>{
    await render('coordinator',id);expect(host.textContent).toContain(phone);expect(button('تعديل الأسرة')).toBeUndefined();expect(button('إضافة طفل')).toBeUndefined();expect(button('إضافة رقم')).toBeUndefined();expect(button('حفظ الإجابة')).toBeUndefined();expect(button('تسجيل الاعتراض')).toBeUndefined();
    await expect(changeFamily(me('coordinator'),current.family,{method:'PATCH',suffix:'',body:{}},signal())).rejects.toMatchObject({code:'forbidden'});
    expect(requests('PATCH','/api/families/'+id)).toHaveLength(0);
  });
  it('does_not_fetch_users_without_permission',async()=>{
    await render('sales');await click('إضافة أسرة');expect(requests('GET','/api/users')).toHaveLength(0);
    await expect(staffList(me('sales'),signal())).rejects.toMatchObject({code:'forbidden'});expect(requests('GET','/api/users')).toHaveLength(0);
  });
  it('restricts_sales_assignment_to_self',()=>{
    expect(assignmentAllowed(me('sales'),self,staff)).toBe(true);expect(assignmentAllowed(me('sales'),other,staff)).toBe(false);
    expect(buildFamilyBody(me('sales'),{...validDraft(),assignee_id:other},labels,staff)).toBeNull();
    expect(assignmentAllowed(me('owner'),other,staff)).toBe(true);expect(assignmentAllowed(me('owner'),'fictional-inactive',staff)).toBe(false);expect(assignmentAllowed(me('owner'),'fictional-teacher',staff)).toBe(false);expect(assignmentAllowed(me('admin'),other,staff)).toBe(false);
  });
  it('requires_family_creation_fields',()=>{
    const d=validDraft();expect(buildFamilyBody(me('sales'),d,labels,[])).not.toBeNull();
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    for(const patch of [{parent_name:''},{parent_name:'\u200b\u202e'},{source_key:''},{next_step:''},{next_step_at:''},{assignee_id:''},{contacts:[]},{next_step_at:'2020-01-01T12:00'}])expect(buildFamilyBody(me('sales'),{...d,...patch},labels,[])).toBeNull();
    expect(familyDraft(me('sales')).priority).toBe('');expect(familyDraft(me('sales')).source_key).toBe('');
  });
  it('rejects_duplicate_normalized_contacts_and_invalid_primary',()=>{
    const d=validDraft();expect(buildFamilyBody(me('sales'),{...d,contacts:[...d.contacts,{phone:'202-555-0101',relation:'other',has_whatsapp:''}]},labels,[])).toBeNull();
    expect(buildFamilyBody(me('sales'),{...d,primary:1},labels,[])).toBeNull();
  });
  it('does_not_open_out_of_scope_duplicate',async()=>{
    duplicate={exists:true,family_id:null,phone_e164:phone};
    await render('sales');await click('إضافة أسرة');await input('اسم ولي الأمر','اسم تجريبي');await input('المصدر','website');await input('الخطوة التالية','متابعة تجريبية');await input('موعد المتابعة',future());await input('رقم التواصل 1',phone);
    await act(async()=>host.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
    expect(requests('GET','/api/families/lookup')).toHaveLength(1);expect(requests('POST','/api/families')).toHaveLength(0);
    expect(host.textContent).toContain('الرقم مرتبط بأسرة بالفعل');expect(button('فتح الأسرة الموجودة')).toBeUndefined();
  });
  it('sends_family_expected_updated_at',()=>{
    const original=family(),d={...familyDraft(me('sales'),original),parent_name:'اسم تجريبي جديد'};
    expect(buildFamilyBody(me('sales'),d,labels,[],original)).toEqual({parent_name:'اسم تجريبي جديد',expected_updated_at:stamp});
  });
  it('blocks_mutations_on_anonymized_family',async()=>{
    current=card({anonymized_at:stamp});await render('owner',id);expect(host.textContent).toContain('مخفية الهوية');expect(button('تعديل الأسرة')).toBeUndefined();expect(button('إضافة طفل')).toBeUndefined();expect(button('عدم التواصل')).toBeUndefined();
    await expect(changeFamily(me('owner'),current.family,{method:'PATCH',suffix:'',body:{}},signal())).rejects.toMatchObject({code:'forbidden'});
    expect(requests('PATCH','/api/families/'+id)).toHaveLength(0);
  });
  it('family detail hides rows that have no value, and shows them when set',async()=>{
    current=card({email:null,state_city:null,language:null,notes:null,country:null,priority:null} as Partial<Family>);await render('owner',id);
    const dts=()=>[...host.querySelectorAll('.sales-details dt')].map(d=>d.textContent);
    for(const t of ['البريد الإلكتروني','الولاية / المدينة','اللغة','الملاحظات','الدولة','الأولوية'])expect(dts()).not.toContain(t);
    expect(host.querySelector('.sales-details')?.textContent).not.toContain('—');
    act(()=>root.unmount());root=createRoot(host);current=card({email:'a@b.co',language:'ar'});await render('owner',id);
    expect(dts()).toEqual(expect.arrayContaining(['البريد الإلكتروني','اللغة']));
  });
  it('blocks_family_detail_outside_sales_scope',async()=>{
    current=card({assignee_id:other});await expect(getFamily(me('sales'),id,signal())).rejects.toMatchObject({code:'not_found'});
  });
  it('requires_child_name',()=>{
    expect(childChange({...childDraft(),name:'  '},labels)).toBeNull();
    expect(childChange({...childDraft(),name:'طفل تجريبي'},labels)?.body.name).toBe('طفل تجريبي');
  });
  it('preserves_recorded_age_and_sends_child_version',()=>{
    const c=card().children[0],d={...childDraft(c),name:'طفل آخر'};
    const change=childChange(d,labels,c);expect(change?.body).toMatchObject({name:'طفل آخر',expected_updated_at:stamp});expect(change?.body).not.toHaveProperty('age');
    expect(childChange({...d,age:'10'},labels,c)?.body.age).toBe(10);
  });
  it('contacts_require_primary_replacement_and_version',()=>{
    expect(removeContactChange(contact)).toBeNull();expect(contactChange({...contactDraft(contact),primary:false},contact)).toBeNull();
    const changed=contactChange({...contactDraft(contact),phone:'+12025550102',relation:'mother'},contact);
    expect(changed?.body).toMatchObject({expected_updated_at:stamp,relation:'mother',is_primary:true});expect(changed?.body).not.toHaveProperty('phone');
    expect(removeContactChange({...contact,is_primary:false})?.body).toEqual({expected_updated_at:stamp});
  });
  it('sends_qualification_expected_updated_at',()=>{
    const a=card().qualification_answers[0];expect(answerChange('email','إجابة تجريبية',labels.qualification_questions,a)?.body).toEqual({question_key:'email',answer:'إجابة تجريبية',expected_updated_at:stamp});
    expect(answerChange('email','  ',labels.qualification_questions,a)).toBeNull();
  });
  it('loads_next_family_cursor',async()=>{
    listCursor='fictional-cursor';await render('sales');
    // الندّافة انتقلت لشريط التحكم في الكور: زر السهم «الصفحة التالية».
    await act(async()=>{host.querySelector<HTMLButtonElement>('button[aria-label="الصفحة التالية"]')!.click();});
    expect(requests('GET','/api/families').map(c=>new URL(String(c[0]),'https://example.invalid').searchParams.get('cursor'))).toEqual([null,'fictional-cursor']);
    expect(host.textContent).toContain('أسرة ثانية');expect(host.textContent).not.toContain('أسرة تجريبية');
    expect(host.textContent).toContain('الإجمالي بالفلتر الحالي: 2 أسرة.');
  });
  it('finds a family by a child name, shows the child, and opens a single result on its own',async()=>{
    transport.mockImplementation(async (url:string,init?:RequestInit)=>{
      const u=new URL(url,'https://example.invalid');
      if(u.pathname.startsWith('/api/settings/labels/')){const key=u.pathname.split('/').at(-1) as keyof FamilyLabels;return response({labels:labels[key]??[]});}
      if(u.pathname==='/api/families'&&init?.method==='GET'){
        const name=u.searchParams.get('name');
        if(name==='سيف')return response({families:[{...family({id:'fictional-seif',parent_name:'أسرة سيف'}),matched_child:'سيف'}],next_cursor:null,total:1});
        return response({families:[current.family],next_cursor:null,total:1});
      }
      if(u.pathname==='/api/families/fictional-seif'&&init?.method==='GET')return response({...card({id:'fictional-seif',parent_name:'أسرة سيف'}),family:family({id:'fictional-seif',parent_name:'أسرة سيف'})});
      return response({error:{code:'not_found',message:hidden}},404);
    });
    await render('owner');await input('بحث باسم الأسرة أو الطفل','سيف');
    await act(async()=>{await new Promise(r=>setTimeout(r,450));});
    const names=requests('GET','/api/families').map(c=>new URL(String(c[0]),'https://example.invalid').searchParams.get('name'));
    expect(names).toContain('سيف');
    expect(host.textContent).toContain('أسرة سيف');
    // بعد البحث مفيش صفحة تالية: زرار «التالية» موجود بس معطّل (النص لوحده مش دليل لأن «الخطوة التالية» بتظهر في الصفوف).
    expect(Array.from(host.querySelectorAll('button')).some(b=>b.textContent==='التالية')).toBe(false);
  });
  it('searches family names on the server after a debounce, not inside the loaded page',async()=>{
    await render('owner');await input('بحث باسم الأسرة أو الطفل','هال');
    await act(async()=>{await new Promise(r=>setTimeout(r,450));});
    const names=requests('GET','/api/families').map(c=>new URL(String(c[0]),'https://example.invalid').searchParams.get('name'));
    expect(names).toContain('هال');
    expect(host.textContent).not.toContain('(الصفحة الحالية)');
  });
  it('lost_list_uses_server_reasons_and_sales_scope',async()=>{
    await render('sales');await click('عملاء يحتاجون متابعة');expect(requests('GET','/api/families/lost')).toHaveLength(1);
    const table=host.querySelector('table');expect(table?.textContent).toContain('المسؤول مش نشط');expect(table?.textContent).not.toContain('أسرة خارج النطاق');expect(table?.textContent).not.toContain('موعد متابعة فات');
  });
  it('renders_configured_labels_not_fixed_labels',async()=>{
    // عمود «المصدر» اتشال من القائمة (قرار الأب 4 Dec)، فالمصدر المخصص بيتأكد في صفحة الأسرة مش في الجدول.
    await render('sales');expect(host.textContent).toContain('مرحلة مخصصة تجريبية');expect(host.querySelector('table')?.textContent).not.toContain('المصدر');
    await click('أسرة تجريبية');expect(host.textContent).toContain('مستوى تجريبي');expect(host.textContent).toContain('اعتراض تجريبي');
  });
  it('requires_review_after_uncertain_family_write',async()=>{
    const fallback=transport.getMockImplementation() as unknown as (url: string, init?: RequestInit) => Promise<Response>;
    transport.mockImplementation(async (url:string,init?:RequestInit)=>init?.method==='POST'&&url.endsWith('/opt-out')?response({error:{code:'internal',message:hidden}},500):fallback(url,init));
    vi.spyOn(window,'confirm').mockReturnValue(true);await render('sales',id);await click('عدم التواصل');
    expect(requests('POST','/api/families/'+id+'/opt-out')).toHaveLength(1);expect(button('عدم التواصل')?.disabled).toBe(true);
    expect(button('راجعت البيانات، السماح بالتعديل')).toBeUndefined();
    await click('مراجعة البيانات من النظام');expect(requests('GET','/api/families/'+id)).toHaveLength(2);expect(button('عدم التواصل')?.disabled).toBe(true);
    await click('راجعت البيانات، السماح بالتعديل');expect(button('عدم التواصل')?.disabled).toBe(false);expect(requests('POST','/api/families/'+id+'/opt-out')).toHaveLength(1);
  });
  it('refreshes_family_after_conflict_without_replay',async()=>{
    const fallback=transport.getMockImplementation() as unknown as (url: string, init?: RequestInit) => Promise<Response>;
    transport.mockImplementation(async (url:string,init?:RequestInit)=>init?.method==='POST'&&url.endsWith('/opt-out')?response({error:{code:'conflict',message:hidden}},409):fallback(url,init));
    vi.spyOn(window,'confirm').mockReturnValue(true);await render('sales',id);await click('عدم التواصل');
    expect(requests('POST','/api/families/'+id+'/opt-out')).toHaveLength(1);expect(requests('GET','/api/families/'+id)).toHaveLength(2);
    expect(host.textContent).toContain('البيانات اتغيّرت');expect(host.textContent).not.toContain('تم الحفظ.');
  });
});
