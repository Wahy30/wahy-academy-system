import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_GRANTS } from '../../../../contracts/permissions';
import type { Me } from '../../../../web/api';
import { todayInCairo } from '../../../../web/format';
import { CAIRO_TZ, weekdayOf, zonedToUtc } from '../../../../shared/time';
import type { Teacher } from '../../../teachers/ui/client';
import { Trials } from '../Trials';
import type { BookingForm } from '../BookingForm';
import type { TrialDetail } from '../TrialDetail';
import type { Action, BookingFamily, Selection, Trial } from '../validation';
const probe=vi.hoisted(()=>({booking:null as Parameters<typeof BookingForm>[0]|null,detail:null as Parameters<typeof TrialDetail>[0]|null,run:vi.fn()}));
vi.mock('../../../../web/useMutation',async importOriginal=>{
  const actual=await importOriginal<typeof import('../../../../web/useMutation')>(),{useRef}=await import('react');
  return {...actual,useMutation:()=>{
    const state=actual.useMutation(),latest=useRef(state);latest.current=state;
    const facade=useRef<ReturnType<typeof actual.useMutation>|null>(null);
    if(!facade.current)facade.current={get pending(){return latest.current.pending;},get message(){return latest.current.message;},get uncertain(){return latest.current.uncertain;},run:<T,>(op:(signal:AbortSignal)=>Promise<T>)=>{probe.run();return latest.current.run(op);},resetAfterReview:()=>latest.current.resetAfterReview()};
    return facade.current;
  }};
});
vi.mock('../BookingForm',async importOriginal=>{
  const actual=await importOriginal<typeof import('../BookingForm')>();
  return {...actual,BookingForm:(props:Parameters<typeof actual.BookingForm>[0])=>{useLayoutEffect(()=>{probe.booking=props;},[props]);return <actual.BookingForm {...props}/>;}};
});
vi.mock('../TrialDetail',async importOriginal=>{
  const actual=await importOriginal<typeof import('../TrialDetail')>();
  return {...actual,TrialDetail:(props:Parameters<typeof actual.TrialDetail>[0])=>{useLayoutEffect(()=>{probe.detail=props;},[props]);return <actual.TrialDetail {...props}/>;}};
});
const stamp='2026-11-25T09:00:00.000Z',day=todayInCairo(),start=zonedToUtc(day,'12:00',CAIRO_TZ).toISOString(),end=new Date(Date.parse(start)+30*60_000).toISOString();
const teacher:Teacher={id:'fictional-teacher',user_id:'fictional-user',name:'مدرس تجريبي',gender:'male',subjects:[],languages:[],max_weekly_minutes:600,active:true,updated_at:stamp};
const family:BookingFamily={id:'fictional-family',assignee_id:'fictional-user',parent_name:'أسرة تجريبية',timezone:null,stage_key:'qualified',deleted_at:null,merged_into_id:null,anonymized_at:null,contact_opt_out:false,children:[{id:'fictional-child',name:'طفل تجريبي'}]};
const side={tz:CAIRO_TZ,date:day,weekday:weekdayOf(day),start:'12:00',end:'12:30',end_date:day};
const trial:Trial={id:'fictional-trial',family_id:family.id,child_id:family.children[0]!.id,teacher_id:teacher.id,status:'booked',starts_at:start,ends_at:end,duration_min:30,cairo:side,client:null,rescheduled_from_id:null,waiting_group_link:true,group_stage:'link_pending',group_link_deadline_at:stamp,group_link_sent_at:null,group_joined_at:null,report:null,offer_sent_at:null,created_at:stamp,updated_at:stamp};
const future='2099-01-01',futureStart=future+'T12:00:00.000Z',futureEnd=future+'T12:30:00.000Z',futureSide={...side,date:future,end_date:future,weekday:weekdayOf(future),start:'14:00',end:'14:30'};
const selection:Selection={query:{teacher_id:teacher.id,from:future,days:7,duration_min:30,family_id:family.id},result:{teacher_id:teacher.id,duration_min:30,bookable:true,client_tz:null,slots:[{starts_at:futureStart,ends_at:future+'T13:00:00.000Z',cairo:{...futureSide,end:'15:00'},client:null}]},starts_at:futureStart};
const me:Me={user:{id:'fictional-user',name:'موظف تجريبي',username:'fictional',role:'owner',totp_enabled:true,mfa_required:true},permissions:Object.keys(ROLE_GRANTS.owner)};
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status});
function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};}
describe('trial submit boundary and review',()=>{
  let root:Root,host:HTMLDivElement,current:Trial,writes:number,detailReads:number,reviewFails:boolean,writeResponse:()=>Promise<Response>,fetchMock:ReturnType<typeof vi.fn<(url:string,init?:RequestInit)=>Promise<Response>>>;
  beforeEach(()=>{
    probe.booking=null;probe.detail=null;probe.run.mockClear();current=trial;writes=0;detailReads=0;reviewFails=false;writeResponse=async()=>response({error:{code:'internal'}},500);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);
    fetchMock=vi.fn(async(url:string,init?:RequestInit):Promise<Response>=>{
      const u=new URL(url,'https://fictional.test'),p=u.pathname;
      if(p.startsWith('/api/settings/labels/'))return response({labels:[]});
      if(p==='/api/teachers')return response({teachers:[teacher]});
      if(p==='/api/teachers/'+teacher.id)return response({teacher,availability:[]});
      if(p==='/api/families')return response({families:[family],next_cursor:null});
      if(p==='/api/families/'+family.id)return response({family,children:family.children});
      if(p==='/api/pipeline/families/'+family.id+'/history')return response({family_id:family.id,current:{stage_key:'qualified'},history:[]});
      if(p.startsWith('/api/trials')&&init?.method==='POST'){writes++;return writeResponse();}
      if(p==='/api/trials/'+current.id){detailReads++;return reviewFails?response({error:{code:'internal'}},500):response({trial:current});}
      if(p==='/api/trials'){const target=u.searchParams.get('from')===future;return target&&reviewFails?response({error:{code:'internal'}},500):response({trials:target?[]:[current]});}
      return response({error:{code:'not_found'}},404);
    });vi.stubGlobal('fetch',fetchMock);
  });
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();probe.booking=null;probe.detail=null;vi.unstubAllGlobals();});
  const button=(name:string)=>Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b=>b.textContent===name);
  async function click(name:string){const b=button(name);expect(b).toBeDefined();await act(async()=>b!.click());}
  async function render(){await act(async()=>root.render(<Trials me={me}/>));}
  async function open(){await render();await click('فتح التجربة');expect(probe.detail).not.toBeNull();}
  async function create(){await render();await click('حجز تجربة');expect(probe.booking).not.toBeNull();}
  async function rebook(){await open();await click('إعادة الحجز');expect(probe.booking).not.toBeNull();}
  const uncertain=()=>{expect(writes).toBe(1);expect(probe.run).toHaveBeenCalledTimes(1);expect(host.textContent).toContain('نتيجة العملية غير مؤكدة');};
  const blocked=()=>{expect(writes).toBe(1);expect(probe.run).toHaveBeenCalledTimes(1);};
  const submitBooking=(p:Parameters<typeof BookingForm>[0])=>p.onSave(family,family.children[0]!.id,selection,teacher);
  const report:Action={kind:'report',level_key:'beginner',plan:'خطة تجريبية',lessons_per_week:3};
  it('booking_submit_does_not_forward_write_while_uncertain',async()=>{await create();const retained=probe.booking!;await act(async()=>submitBooking(retained));uncertain();await act(async()=>submitBooking(retained));blocked();});
  it('rebook_submit_does_not_forward_write_while_uncertain',async()=>{await rebook();const retained=probe.booking!;await act(async()=>submitBooking(retained));uncertain();await act(async()=>submitBooking(retained));blocked();});
  it('trial_action_submit_does_not_forward_write_while_uncertain',async()=>{await open();const retained=probe.detail!;await act(async()=>retained.onAction({kind:'cancel'}));uncertain();await act(async()=>retained.onAction({kind:'cancel'}));blocked();});
  it('report_submit_does_not_forward_write_while_uncertain',async()=>{current={...trial,status:'attended',waiting_group_link:false,group_stage:null};await open();const retained=probe.detail!;await act(async()=>retained.onAction(report));uncertain();await act(async()=>retained.onAction(report));blocked();});
  it('does_not_unlock_trial_mutation_after_failed_review',async()=>{await open();const retained=probe.detail!;await act(async()=>retained.onAction({kind:'cancel'}));uncertain();reviewFails=true;await click('مراجعة البيانات من السيستم');expect(button('راجعت البيانات، السماح بالتعديل')).toBeUndefined();await act(async()=>retained.onAction({kind:'cancel'}));blocked();});
  it('does_not_unlock_booking_after_failed_review',async()=>{await create();const retained=probe.booking!;await act(async()=>submitBooking(retained));uncertain();reviewFails=true;await click('مراجعة البيانات من السيستم');expect(button('راجعت البيانات، السماح بالتعديل')).toBeUndefined();await act(async()=>submitBooking(retained));blocked();});
  it('does_not_allow_second_booking_while_first_is_pending',async()=>{await create();const slow=deferred<Response>();writeResponse=()=>slow.promise;const retained=probe.booking!;await act(async()=>submitBooking(retained));blocked();await act(async()=>submitBooking(retained));blocked();await act(async()=>slow.resolve(response({error:{code:'internal'}},500)));uncertain();});
  it('does_not_unlock_booking_after_malformed_success_ack',async()=>{await create();writeResponse=async()=>response({trial:{...trial,id:'fictional-new-trial',starts_at:futureStart,ends_at:futureEnd,cairo:futureSide,child_id:'fictional-other-child'}});const retained=probe.booking!;await act(async()=>submitBooking(retained));uncertain();await act(async()=>submitBooking(retained));blocked();});
  it('keeps_uncertain_trial_lock_across_action_dialog_changes',async()=>{await open();const retained=probe.detail!;await act(async()=>retained.onAction({kind:'group',group_link_sent:true}));uncertain();expect(button('إلغاء التجربة')?.disabled).toBe(true);await act(async()=>retained.onAction({kind:'cancel'}));blocked();await act(async()=>probe.detail!.onAction({kind:'group',group_joined:true}));blocked();});
  it('requires_successful_read_and_explicit_confirmation_before_next_trial_action',async()=>{await open();const retained=probe.detail!;await act(async()=>retained.onAction({kind:'cancel'}));uncertain();await click('مراجعة البيانات من السيستم');expect(detailReads).toBe(2);expect(button('راجعت البيانات، السماح بالتعديل')).toBeDefined();await act(async()=>probe.detail!.onAction({kind:'cancel'}));blocked();await click('راجعت البيانات، السماح بالتعديل');await act(async()=>probe.detail!.onAction({kind:'cancel'}));expect(writes).toBe(2);expect(probe.run).toHaveBeenCalledTimes(2);});
  it('reviews_target_booking_day_without_automatically_replaying_write',async()=>{await create();const retained=probe.booking!;await act(async()=>submitBooking(retained));uncertain();await click('مراجعة البيانات من السيستم');const target=fetchMock.mock.calls.find(c=>c[0].startsWith('/api/trials?')&&c[0].includes('from='+future));expect(target).toBeDefined();expect(button('راجعت البيانات، السماح بالتعديل')).toBeDefined();await click('راجعت البيانات، السماح بالتعديل');blocked();expect(button('حجز تجربة')).toBeDefined();});
});
