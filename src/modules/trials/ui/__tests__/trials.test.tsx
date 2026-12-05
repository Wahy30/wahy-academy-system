import { act } from 'react';
import { expectArabicControlNames } from '../../../../web/__tests__/arabic-control-names';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me, Role } from '../../../../web/api';
import { ROLE_GRANTS } from '../../../../contracts/permissions';
import { formatInstant, todayInCairo } from '../../../../web/format';
import { zonedToUtc, CAIRO_TZ, weekdayOf } from '../../../../shared/time';
import type { Teacher } from '../../../teachers/ui/client';
import { Trials } from '../Trials';
import { BookingForm } from '../BookingForm';
import { TrialDetail } from '../TrialDetail';
import { type BookingFamily, type Trial, type Window } from '../validation';
const stamp='2026-11-25T09:00:00.000Z',version='2026-11-25T09:01:00.000Z',day=todayInCairo(),start=zonedToUtc(day,'12:00',CAIRO_TZ).toISOString(),end=new Date(Date.parse(start)+30*60_000).toISOString();
const teacher:Teacher={id:'fictional-teacher',user_id:'fictional-user',name:'مدرس تجريبي',gender:'male',subjects:[],languages:[],max_weekly_minutes:600,active:true,updated_at:stamp},teacher2={...teacher,id:'fictional-teacher-2',name:'مدرس تجريبي تاني'};
const family:BookingFamily={id:'fictional-family',assignee_id:'fictional-user',parent_name:'أسرة تجريبية',timezone:null,stage_key:'qualified',deleted_at:null,merged_into_id:null,anonymized_at:null,contact_opt_out:false,children:[{id:'fictional-child',name:'طفل تجريبي'},{id:'fictional-child-2',name:'طفل تاني'}]};
const family2={...family,id:'fictional-family-2',parent_name:'أسرة تانية'};
const side={tz:CAIRO_TZ,date:day,weekday:weekdayOf(day),start:'12:00',end:'12:30',end_date:day};
const base:Trial={id:'fictional-trial',child_id:family.children[0]!.id,family_id:family.id,teacher_id:teacher.id,status:'booked',starts_at:start,ends_at:end,duration_min:30,cairo:side,client:null,rescheduled_from_id:null,waiting_group_link:true,group_stage:'link_pending',group_link_deadline_at:stamp,group_link_sent_at:null,group_joined_at:null,report:null,offer_sent_at:null,created_at:stamp,updated_at:stamp};
const plan='خطة تعليمية تجريبية خاصة',report={level_key:'beginner',plan,lessons_per_week:3,submitted_at:stamp};
const attended:Trial={...base,status:'attended',waiting_group_link:false,group_stage:null,group_link_deadline_at:null};
const me=(role:Role):Me=>({user:{id:'fictional-user',name:'موظف تجريبي',username:'fictional',role,totp_enabled:true,mfa_required:false},permissions:Object.keys(ROLE_GRANTS[role])});
const label=(key:string,label:string)=>({key,label,default_label:label,customized:true});
const labels:Record<string,unknown[]>={trial_statuses:[label('booked','حالة حجز مخصصة'),label('attended','حضور مخصص'),label('cancelled','إلغاء مخصص')],child_levels:[label('beginner','مستوى مخصص تجريبي')]};
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status});
const future='2099-01-01',futureStart=future+'T12:00:00.000Z',futureEnd=future+'T14:00:00.000Z';
function windowAt(hour:string):Window{const first=future+'T'+hour+':00:00.000Z',last=new Date(Date.parse(first)+120*60_000).toISOString();return {starts_at:first,ends_at:last,cairo:{...side,date:future,end_date:future,weekday:weekdayOf(future),start:String(Number(hour)+2).padStart(2,'0')+':00',end:String(Number(hour)+4).padStart(2,'0')+':00'},client:null};}
const window=windowAt('12');
function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};}
describe('trial screens',()=>{
  let host:HTMLDivElement,root:Root,current:Trial,familyData:BookingFamily,conflict:boolean,actor:Me,formSave:ReturnType<typeof vi.fn<Parameters<typeof BookingForm>[0]['onSave']>>,slotOverride:((url:URL,init?:RequestInit)=>Promise<Response>)|null,fetchMock:ReturnType<typeof vi.fn<(url:string,init?:RequestInit)=>Promise<Response>>>,writeVersion:number;
  beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);
    current=base;familyData=family;conflict=false;actor=me('owner');formSave=vi.fn<Parameters<typeof BookingForm>[0]['onSave']>();slotOverride=null;writeVersion=0;
    fetchMock=vi.fn(async(url:string,init?:RequestInit):Promise<Response>=>{
      const u=new URL(url,'https://fictional.test'),p=u.pathname;
      if(p.startsWith('/api/settings/labels/'))return response({labels:labels[p.split('/').at(-1)??'']??[]});
      if(p==='/api/teachers')return response({teachers:[teacher,teacher2]});
      if(p==='/api/teachers/me'||p==='/api/teachers/'+teacher.id)return response({teacher,availability:[]});
      if(p==='/api/teachers/'+teacher2.id)return response({teacher:teacher2,availability:[]});
      if(p==='/api/families')return response({families:[familyData,family2],next_cursor:null});
      if(p.startsWith('/api/families/')){const f=p.endsWith(family2.id)?family2:familyData;return response({family:{...f,primary_phone:'fictional-private-phone'},contacts:[],children:f.children,qualification_answers:[],objections:[]});}
      if(p.startsWith('/api/pipeline/families/')&&p.endsWith('/history'))return response({family_id:p.split('/')[4],current:{stage_key:'qualified'},history:[]});
      if(p==='/api/trials/slots')return slotOverride?slotOverride(u,init):response({teacher_id:u.searchParams.get('teacher_id'),duration_min:Number(u.searchParams.get('duration_min')),bookable:true,client_tz:null,slots:[window]});
      if(p==='/api/trials'&&init?.method==='GET')return response({trials:[current]});
      if(p==='/api/trials/'+current.id&&init?.method==='GET')return response({trial:current});
      if(p.startsWith('/api/trials')&&init?.method==='POST'){
        if(conflict)return response({error:{code:'conflict',message:'fictional-private-conflict'}},409);
        const b=JSON.parse(String(init.body)) as Record<string,unknown>,at=new Date(Date.parse(version)+(writeVersion++)*60_000).toISOString();
        if(p.endsWith('/group'))return response({trial:{...current,updated_at:at,group_link_sent_at:at,group_joined_at:b.group_joined===true?at:null,waiting_group_link:b.group_joined!==true,group_stage:b.group_joined===true?'joined':'join_pending'}});
        if(p.endsWith('/report'))return response({trial:{...current,updated_at:at,report:{level_key:b.level_key,plan:b.plan,lessons_per_week:b.lessons_per_week,submitted_at:at}}});
      }
      return response({error:{code:'not_found'}},404);
    });vi.stubGlobal('fetch',fetchMock);
    if(!HTMLDialogElement.prototype.showModal)Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,writable:true,value:function(this:HTMLDialogElement){this.setAttribute('open','');}});
    if(!HTMLDialogElement.prototype.close)Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,writable:true,value:function(this:HTMLDialogElement){this.removeAttribute('open');}});
    vi.spyOn(HTMLDialogElement.prototype,'showModal').mockImplementation(function(this:HTMLDialogElement){this.setAttribute('open','');});
    vi.spyOn(HTMLDialogElement.prototype,'close').mockImplementation(function(this:HTMLDialogElement){this.removeAttribute('open');});
  });
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();vi.unstubAllGlobals();});
  const button=(name:string)=>Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b=>b.textContent===name);
  const field=<T extends HTMLElement>(name:string,selector:string):T=>{const el=Array.from(host.querySelectorAll<HTMLLabelElement>('label')).find(l=>l.textContent?.startsWith(name))?.querySelector<T>(selector);expect(el).toBeDefined();return el!;};
  const input=(name:string)=>field<HTMLInputElement>(name,'input');
  async function click(name:string){const b=button(name);expect(b).toBeDefined();await act(async()=>b!.click());}
  async function select(name:string,value:string){const el=field<HTMLSelectElement>(name,'select');await act(async()=>{el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));});}
  async function fill(name:string,value:string){const el=input(name);await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));});}
  async function render(role:Role){actor=me(role);await act(async()=>root.render(<Trials me={actor}/>));}
  async function open(role:Role){await render(role);await click('فتح التجربة');}
  const reads=(prefix:string)=>fetchMock.mock.calls.filter(c=>c[0].startsWith(prefix)).length;
  const writes=()=>fetchMock.mock.calls.filter(c=>c[0].startsWith('/api/trials')&&c[1]?.method==='POST');
  async function renderBooking(old?:Trial){await act(async()=>root.render(<BookingForm me={actor} teachers={[teacher,teacher2]} old={old} knownFamily={null} busy={false} refreshToken={0} onSave={formSave} onCancel={vi.fn()}/>));}
  async function prepareBooking(){await select('الأسرة',family.id);await select('الطفل',family.children[0]!.id);await select('المدرس',teacher.id);await fill('من تاريخ أوقات التدريس المتاحة',future);}
  async function loadSlot(){await fill('مدة التجربة بالدقائق','30');await click('عرض المواعيد الفاضية');await click('اختار الفترة');expect(button('تأكيد الحجز')?.disabled).toBe(false);}
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  it('names trial filters, booking picker, selected slot and rebooking controls in Arabic',async()=>{
    await render('owner');expectArabicControlNames(host,6);
    await click('حجز تجربة');expectArabicControlNames(host,6);
    await prepareBooking();await loadSlot();
    expect(host.querySelector('input[type="number"][min="0"]')).not.toBeNull();expectArabicControlNames(host,8);
    await click('رجوع للتجارب');await click('فتح التجربة');
    expectArabicControlNames(host,0);
    await click('إلغاء التجربة');expect(host.querySelector('dialog[open]')).not.toBeNull();expectArabicControlNames(host,0);
    const back=host.querySelector<HTMLButtonElement>('dialog button.link')!;await act(async()=>back.click());
    await click('إعادة الحجز');expectArabicControlNames(host,4);
  });
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  it('names trial report fields in Arabic',async()=>{
    current=attended;await open('owner');await click('كتابة التقرير');
    expectArabicControlNames(host,3);
    expect(host.querySelector<HTMLTextAreaElement>('form textarea')?.labels?.length).toBe(1);
  });
  it('renders_configured_trial_status_labels',async()=>{await render('sales');expect(host.textContent).toContain('حالة حجز مخصصة');expect(host.textContent).not.toContain('booked');});
  it('renders_configured_report_level_labels',async()=>{current={...attended,report};await open('owner');expect(host.textContent).toContain('مستوى مخصص تجريبي');expect(host.textContent).toContain(plan);});
  it('marketing_sees_report_status_only_without_free_text_or_level_or_lessons',async()=>{current={...attended,report};await open('marketing');expect(host.textContent).toContain('التقرير مسجل');expect(host.textContent).not.toContain(plan);expect(host.textContent).not.toContain('مستوى مخصص تجريبي');expect(host.textContent).not.toContain('الحصص الأسبوعية');expect(button('تعديل التقرير')).toBeUndefined();expect(button('تسجيل إرسال العرض')).toBeUndefined();});
  it('does_not_load_teacher_directory_for_marketing',async()=>{await open('marketing');expect(reads('/api/teachers')).toBe(0);expect(button('حجز تجربة')).toBeUndefined();});
  it('teacher_sees_own_trial_ids_without_child_names_or_family_loaders',async()=>{current={...attended,report:null};await open('teacher');expect(reads('/api/teachers/me')).toBe(1);expect(reads('/api/families')).toBe(0);expect(host.textContent).toContain(base.child_id);expect(host.textContent).not.toContain(family.children[0]!.name);expect(button('كتابة التقرير')).toBeDefined();expect(button('إلغاء التجربة')).toBeUndefined();});
  it('does_not_render_family_phone_in_trial_screens',async()=>{await open('owner');expect(host.textContent).toContain(family.parent_name);expect(host.textContent).not.toContain('fictional-private-phone');});
  it('sales_trial_actions_remain_available_when_family_scope_denies_detail',async()=>{familyData={...family,assignee_id:'fictional-other-user'};await open('sales');expect(host.textContent).not.toContain(family.parent_name);expect(host.textContent).toContain('الإجراءات المسموحة من السيستم');expect(button('إلغاء التجربة')).toBeDefined();expect(button('إعادة الحجز')).toBeDefined();});
  it('trial_detail_does_not_render_injected_foreign_family_names',async()=>{await act(async()=>root.render(<TrialDetail me={me('sales')} trial={base} own={null} known={[]} family={{...family,assignee_id:'fictional-other-user'}} teachers={[teacher]} labels={{trial_statuses:[],child_levels:[]}} busy={false} onAction={vi.fn()} onRebook={vi.fn()}/>));expect(host.textContent).toContain(base.family_id);expect(host.textContent).not.toContain(family.parent_name);expect(host.textContent).not.toContain(family.children[0]!.name);});
  it('trial_detail_does_not_render_names_from_wrong_family_id',async()=>{await act(async()=>root.render(<TrialDetail me={me('owner')} trial={base} own={null} known={[]} family={family2} teachers={[teacher]} labels={{trial_statuses:[],child_levels:[]}} busy={false} onAction={vi.fn()} onRebook={vi.fn()}/>));expect(host.textContent).toContain(base.family_id);expect(host.textContent).not.toContain(family2.parent_name);});
  it('renders_trial_group_deadline_from_server',async()=>{await open('sales');expect(host.textContent).toContain('مهلة جروب واتساب التجربة: '+formatInstant(stamp));});
  it('renders_join_pending_separately_from_link_pending',async()=>{current={...base,group_stage:'join_pending',group_link_sent_at:stamp};await open('sales');expect(host.textContent).toContain('الرابط اتبعت، مستني دخول جروب واتساب التجربة');expect(host.textContent).not.toContain('الرابط لسه متبعتش');expect(button('الرابط اتبعت')).toBeUndefined();expect(button('الأسرة دخلت جروب واتساب التجربة')).toBeDefined();});
  it('renders_null_client_timezone_without_inventing_timezone',async()=>{await open('owner');expect(host.textContent).toContain('مش محدد');});
  it('renders_cross_midnight_trial_with_end_date',async()=>{current={...base,cairo:{...side,start:'23:30',end:'00:00',end_date:'2099-01-02'}};await open('owner');expect(host.textContent).toContain('11:30 م');expect(host.textContent).toContain('12:00 ص');});
  it('does_not_render_raw_trial_conflict_message',async()=>{conflict=true;await open('owner');await click('إلغاء التجربة');await click('تأكيد الإجراء');expect(writes()).toHaveLength(1);expect(host.textContent).not.toContain('fictional-private-conflict');expect(host.textContent).toContain('البيانات اتغيّرت من وقت ما فتحت الصفحة');});
  it('does_not_log_or_persist_trial_report_data',async()=>{current=attended;const log=vi.spyOn(console,'log'),storage=vi.spyOn(Storage.prototype,'setItem');await open('owner');await click('كتابة التقرير');await select('المستوى','beginner');const textarea=field<HTMLTextAreaElement>('الخطة التعليمية','textarea');await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(textarea,plan);textarea.dispatchEvent(new Event('input',{bubbles:true}));});await fill('الحصص الأسبوعية','3');await click('حفظ التقرير');expect(writes()).toHaveLength(1);expect(log).not.toHaveBeenCalled();expect(storage).not.toHaveBeenCalled();expect(host.textContent).toContain(plan);});
  it('uses_latest_ack_version_on_next_ui_action_even_if_detail_is_stale',async()=>{await open('owner');await click('الرابط اتبعت');await click('تأكيد الإجراء');expect(button('الرابط اتبعت')).toBeUndefined();await click('الأسرة دخلت جروب واتساب التجربة');await click('تأكيد الإجراء');expect(writes()).toHaveLength(2);expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({expected_updated_at:version,group_joined:true});});
  it('starts_booking_with_unselected_duration',async()=>{await renderBooking();expect(input('مدة التجربة بالدقائق').value).toBe('');expect(button('عرض المواعيد الفاضية')?.disabled).toBe(true);expect(reads('/api/trials/slots')).toBe(0);});
  it('does_not_load_slots_without_selected_duration',async()=>{await renderBooking();await prepareBooking();expect(input('مدة التجربة بالدقائق').value).toBe('');expect(button('عرض المواعيد الفاضية')?.disabled).toBe(true);const form=host.querySelector<HTMLFormElement>('form')!;await act(async()=>{form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});expect(reads('/api/trials/slots')).toBe(0);});
  it('rebook_starts_with_existing_duration_not_a_new_default',async()=>{await renderBooking(base);expect(input('مدة التجربة بالدقائق').value).toBe(String(base.duration_min));});
  it('invalidates_selected_slot_when_teacher_changes',async()=>{await renderBooking();await prepareBooking();await loadSlot();await select('المدرس',teacher2.id);expect(button('تأكيد الحجز')?.disabled).toBe(true);expect(button('اختار الفترة')).toBeUndefined();});
  it('invalidates_selected_slot_when_duration_changes',async()=>{await renderBooking();await prepareBooking();await loadSlot();await fill('مدة التجربة بالدقائق','45');expect(button('تأكيد الحجز')?.disabled).toBe(true);expect(button('اختار الفترة')).toBeUndefined();});
  it('invalidates_selected_slot_when_child_changes',async()=>{await renderBooking();await prepareBooking();await loadSlot();await select('الطفل',family.children[1]!.id);expect(button('تأكيد الحجز')?.disabled).toBe(true);expect(button('اختار الفترة')).toBeUndefined();});
  it('invalidates_selected_slot_when_family_changes',async()=>{await renderBooking();await prepareBooking();await loadSlot();await select('الأسرة',family2.id);expect(button('تأكيد الحجز')?.disabled).toBe(true);expect(button('اختار الفترة')).toBeUndefined();});
  it('invalidates_selected_slot_when_date_range_changes',async()=>{await renderBooking();await prepareBooking();await loadSlot();await fill('من تاريخ أوقات التدريس المتاحة','2099-01-02');expect(button('تأكيد الحجز')?.disabled).toBe(true);expect(button('اختار الفترة')).toBeUndefined();});
  it('invalidates_selected_slot_when_days_change',async()=>{await renderBooking();await prepareBooking();await loadSlot();await fill('عدد أيام البحث','8');expect(button('تأكيد الحجز')?.disabled).toBe(true);expect(button('اختار الفترة')).toBeUndefined();});
  it('refreshes_slots_after_conflict_without_replaying_booking',async()=>{conflict=true;await render('owner');await click('حجز تجربة');await prepareBooking();await loadSlot();expect(reads('/api/trials/slots')).toBe(1);await click('تأكيد الحجز');expect(writes()).toHaveLength(1);expect(reads('/api/trials/slots')).toBe(2);expect(button('تأكيد الحجز')?.disabled).toBe(true);});
  it('ignores_out_of_order_slot_search_response',async()=>{const slow=deferred<Response>();slotOverride=(u)=>u.searchParams.get('duration_min')==='30'?slow.promise:Promise.resolve(response({teacher_id:teacher.id,duration_min:45,bookable:true,client_tz:null,slots:[windowAt('15')]}));await renderBooking();await prepareBooking();await fill('مدة التجربة بالدقائق','30');await click('عرض المواعيد الفاضية');await fill('مدة التجربة بالدقائق','45');await click('عرض المواعيد الفاضية');expect(host.textContent).toContain('5:00 م');await act(async()=>slow.resolve(response({teacher_id:teacher.id,duration_min:30,bookable:true,client_tz:null,slots:[window]})));expect(host.textContent).toContain('5:00 م');expect(host.textContent).not.toContain('2:00 م – 4:00 م');});
  it('ignores_slot_response_after_booking_form_unmounts',async()=>{const slow=deferred<Response>();slotOverride=()=>slow.promise;await renderBooking();await prepareBooking();await fill('مدة التجربة بالدقائق','30');await click('عرض المواعيد الفاضية');const req=fetchMock.mock.calls.find(c=>c[0].startsWith('/api/trials/slots'));expect(req).toBeDefined();await act(async()=>root.render(null));expect(req?.[1]?.signal?.aborted).toBe(true);await act(async()=>slow.resolve(response({teacher_id:teacher.id,duration_min:30,bookable:true,client_tz:null,slots:[window]})));expect(host.textContent).toBe('');});
  it('selects_explicit_utc_start_and_duration_inside_free_window',async()=>{await renderBooking();await prepareBooking();await loadSlot();await click('تأكيد الحجز');expect(formSave).toHaveBeenCalledTimes(1);expect(formSave.mock.calls[0]?.[2]).toMatchObject({starts_at:futureStart,query:{duration_min:30}});expect(window.ends_at).toBe(futureEnd);});
});
