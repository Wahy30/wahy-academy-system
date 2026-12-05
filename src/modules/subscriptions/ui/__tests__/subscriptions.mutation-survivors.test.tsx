import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as client from '../client';
import { defaultLessons, defaultSubscriptions } from '../validation';
import { Subscriptions } from '../Subscriptions';
import { Lessons } from '../Lessons';
import { Packages } from '../Packages';
import { SubscriptionFilters } from '../SubscriptionList';
import { LessonFilters } from '../LessonList';
import { SubscriptionDetail } from '../SubscriptionDetail';
import { day, deferred, fakeBackend, family, lesson, lessonLabels, me, own, response, schedule, sig, stamp, sub, subLabels, transport, urlPath, without } from './fixtures';

describe('Commit 1 survivor: isolated client validation',()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it('rejects_parseable_but_noncanonical_instant_in_subscription_version',async()=>{
    const updated_at='2026-11-25T11:00:00.000+02:00';
    expect(Date.parse(updated_at)).toBe(Date.parse(stamp));
    expect(new Date(updated_at).toISOString()).not.toBe(updated_at);
    const f=transport({subscription:{...sub,updated_at}});
    await expect(client.getSubscription(me(),sub.id,sig)).rejects.toMatchObject({status:500,code:'internal'});
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('rejects_fractional_schedule_weekday_inside_allowed_range',async()=>{
    const f=transport({subscription:{...sub,schedules:[{...schedule,weekday:1.5}]}});
    await expect(client.getSubscription(me(),sub.id,sig)).rejects.toMatchObject({status:500,code:'internal'});
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('rejects_invalid_lesson_to_even_when_lexical_order_is_valid_without_fetch',async()=>{
    const q={...defaultLessons(),to:'abc'};
    expect(q.from<q.to).toBe(true);
    const f=transport({lessons:[]});
    await expect(client.listLessons(me(),q,null,sig)).rejects.toMatchObject({status:400,code:'validation'});
    expect(f).not.toHaveBeenCalled();
  });
});

describe('Commit 1 survivor: isolated screen behavior and component gates',()=>{
  let host:HTMLDivElement,root:Root;
  beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    host=document.createElement('div');document.body.append(host);root=createRoot(host);
  });
  afterEach(async()=>{
    await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();vi.unstubAllGlobals();
  });
  const render=async(node:ReactNode)=>{await act(async()=>root.render(node));};
  const click=async(label:string)=>{
    const button=Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b=>(b.textContent===label||b.dataset.id===label));
    expect(button).toBeDefined();await act(async()=>button!.click());
  };
  const submit=async()=>{
    const form=host.querySelector('form');expect(form).not.toBeNull();
    // Dispatch submit directly so native min/max validation cannot mask the React guard.
    await act(async()=>{form!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
  };
  const changeStatus=async(status:string)=>{
    const select=Array.from(host.querySelectorAll('label')).find(l=>l.firstChild?.textContent==='الحالة')?.querySelector('select');
    expect(select).toBeDefined();
    await act(async()=>{select!.value=status;select!.dispatchEvent(new Event('change',{bubbles:true}));});
    expect(select!.value).toBe(status);
  };
  const requestQuery=(url:string)=>new URL(url,'https://fictional.test').searchParams;
  const backend=()=>{const f=vi.fn(async(url:string,_init?:RequestInit)=>fakeBackend(url));vi.stubGlobal('fetch',f);return f;};

  it('first_subscription_list_request_uses_unconfirmed_default_limit_100',async()=>{
    const f=backend();await render(<Subscriptions me={me()}/>);
    const requests=f.mock.calls.filter(([url])=>urlPath(url)==='/api/subscriptions');
    expect(requests).toHaveLength(1);expect(requestQuery(requests[0]![0]).get('limit')).toBe('100');
    expect(host.innerHTML).toContain(sub.id);
  });

  it('null_client_side_survives_real_client_parser_and_renders_unknown',async()=>{
    const row={...lesson,client:null};
    transport({lessons:[row]});
    const parsed=await client.listLessons(me(),defaultLessons(),null,sig);
    expect(parsed.rows).toEqual([row]);
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>fakeBackend(url,{lessons:[row]})));
    await render(<Lessons me={me()}/>);
    const cells=Array.from(host.querySelectorAll('tbody tr td'));
    expect(cells[0]?.querySelector('[data-id]')?.getAttribute('data-id')).toBe(lesson.id);
    // عمود «الوقت» فيه سطر القاهرة وسطر توقيت الأسرة (غير محدد لما الأسرة مش محددة).
    expect(cells[3]?.textContent).toContain('غير محدد');
    expect(host.querySelector('[role=alert]')).toBeNull();
  });

  // Render the feature directly, not App: App's outer keys must not hide a missing inner key.
  const actorChanges=[['user',me('owner','fictional-other-user')],['permissions',without(me(),'billing.read')]] as const;
  it.each(actorChanges)('subscriptions_inner_key_resets_detail_and_applied_filter_on_%s_change',async(_change,next)=>{
    let current=sub;
    const newRow={...sub,id:'fictional-new-subscription',child_id:'fictional-new-child'};
    const f=vi.fn(async(url:string,_init?:RequestInit)=>fakeBackend(url,{subscriptions:[current]}));
    vi.stubGlobal('fetch',f);
    await render(<Subscriptions me={me()}/>);
    await changeStatus('active');await submit();
    const listCalls=()=>f.mock.calls.filter(([url])=>urlPath(url)==='/api/subscriptions');
    expect(requestQuery(listCalls().at(-1)![0]).get('status')).toBe('active');
    await click(sub.id);expect(host.textContent).toContain('تفاصيل الاشتراك');expect(host.innerHTML).toContain(sub.id);
    current=newRow;f.mockClear();
    await render(<Subscriptions me={next}/>);
    expect(host.textContent).not.toContain('تفاصيل الاشتراك');expect(host.innerHTML).not.toContain(sub.id);
    expect(host.innerHTML).toContain(newRow.id);
    expect(listCalls()).toHaveLength(1);expect(requestQuery(listCalls()[0]![0]).has('status')).toBe(false);
    expect(host.querySelector<HTMLSelectElement>('form select')?.value).toBe('');
  });

  it.each(actorChanges)('lessons_inner_key_resets_applied_filter_and_rows_on_%s_change',async(_change,next)=>{
    let current=lesson;
    const newRow={...lesson,id:'fictional-new-lesson'};
    const f=vi.fn(async(url:string,_init?:RequestInit)=>fakeBackend(url,{lessons:[current]}));
    vi.stubGlobal('fetch',f);
    await render(<Lessons me={me()}/>);
    await changeStatus('scheduled');await submit();
    const listCalls=()=>f.mock.calls.filter(([url])=>urlPath(url)==='/api/lessons');
    expect(requestQuery(listCalls().at(-1)![0]).get('status')).toBe('scheduled');expect(host.querySelector('[data-id="'+lesson.id+'"],[title="'+lesson.id+'"]')).not.toBeNull();
    current=newRow;f.mockClear();
    await render(<Lessons me={next}/>);
    expect(host.querySelector('[data-id="'+lesson.id+'"]')).toBeNull();expect(host.querySelector('[data-id="'+newRow.id+'"]')).not.toBeNull();
    expect(listCalls()).toHaveLength(1);expect(requestQuery(listCalls()[0]![0]).has('status')).toBe(false);
    expect(host.querySelector<HTMLSelectElement>('form select')?.value).toBe('');
  });

  const pauseFields=['حالة حجز المكان','تاريخ الإيقاف المؤقت','تاريخ الرجوع','نهاية حجز المكان','تاريخ التنبيه','تاريخ تحرير المكان'];
  const pauseSnapshot={...sub,paused_at:stamp,pause_reservation_state:'released' as const,pause_return_date:'2026-12-31',pause_hold_until:'2026-12-25',pause_warning_on:'2026-12-18',pause_released_on:'2026-12-25'};
  it.each(['active','stopped'] as const)('pause_only_fields_hidden_for_%s_even_if_payload_contains_pause_snapshot',async status=>{
    await render(<SubscriptionDetail me={me()} subscription={{...pauseSnapshot,status}} labels={subLabels} family={null}/>);
    expect(host.innerHTML).toContain(sub.id);
    const terms=Array.from(host.querySelectorAll('dt')).map(x=>x.textContent);
    for(const label of pauseFields)expect(terms).not.toContain(label);
  });
  it('pause_only_fields_present_when_paused_positive_control',async()=>{
    await render(<SubscriptionDetail me={me()} subscription={{...pauseSnapshot,status:'paused'}} labels={subLabels} family={null}/>);
    const terms=Array.from(host.querySelectorAll('dt')).map(x=>x.textContent);
    for(const label of pauseFields)expect(terms).toContain(label);
  });

  it('packages_money_hint_hidden_without_billing_read_not_just_price_cells',async()=>{
    backend();await render(<Packages me={without(me(),'billing.read')} labels={subLabels.packages}/>);
    expect(host.textContent).toContain('باقة تجريبية مخصصة');
    expect(host.textContent).not.toContain('الأسعار الحالية للقراءة فقط');
    expect(host.textContent).not.toContain('مش عرض سعر لاشتراك مستقبلي');
    expect(host.textContent).not.toContain('افتراض غير مؤكد');
  });
  it('packages_money_hint_present_with_billing_read_positive_control',async()=>{
    backend();await render(<Packages me={me()} labels={subLabels.packages}/>);
    expect(host.querySelector('p.hint')?.textContent).toContain('الأسعار الحالية للقراءة فقط');
  });

  it('packages_component_gate_prevents_client_call_without_subscription_read',async()=>{
    const spy=vi.spyOn(client,'listPackages'),f=backend();
    await render(<Packages me={without(me(),'subscriptions.read')} labels={subLabels.packages}/>);
    expect(host.querySelector('[role=alert]')?.textContent).toBe('الصفحة مش متاحة لحسابك.');
    expect(spy).not.toHaveBeenCalled();expect(f).not.toHaveBeenCalled();
    // Positive control demonstrates the spy sees the actual imported client binding.
    await render(null);const actor=me();await render(<Packages me={actor} labels={subLabels.packages}/>);
    expect(spy).toHaveBeenCalledTimes(1);expect(spy).toHaveBeenCalledWith(actor,expect.any(AbortSignal));
    expect(host.textContent).toContain('باقة تجريبية مخصصة');
  });

  it('lessons_component_list_gate_waits_for_own_teacher_before_calling_client',async()=>{
    const spy=vi.spyOn(client,'listLessons'),slow=deferred<Response>();
    const f=vi.fn(async(url:string,_init?:RequestInit)=>urlPath(url)==='/api/teachers/me'?slow.promise:fakeBackend(url));
    vi.stubGlobal('fetch',f);
    const actor=me('teacher');await render(<Lessons me={actor}/>);
    expect(f.mock.calls.filter(([url])=>urlPath(url)==='/api/teachers/me')).toHaveLength(1);
    expect(spy).not.toHaveBeenCalled();expect(f.mock.calls.filter(([url])=>urlPath(url)==='/api/lessons')).toHaveLength(0);
    await act(async()=>slow.resolve(response({teacher:own,availability:[]})));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(actor,expect.objectContaining({limit:100}),own,expect.any(AbortSignal));
    expect(host.querySelector('[data-id="'+lesson.id+'"],[title="'+lesson.id+'"]')).not.toBeNull();
  });

  it('lessons_component_own_teacher_gate_never_calls_profile_loader_for_all_scope',async()=>{
    const spy=vi.spyOn(client,'ownLessonTeacher'),f=backend();
    await render(<Lessons me={me()}/>);
    expect(host.querySelector('[data-id="'+lesson.id+'"],[title="'+lesson.id+'"]')).not.toBeNull();expect(spy).not.toHaveBeenCalled();
    expect(f.mock.calls.filter(([url])=>urlPath(url)==='/api/teachers/me')).toHaveLength(0);
    await render(null);const actor=me('teacher');await render(<Lessons me={actor}/>);
    expect(spy).toHaveBeenCalledTimes(1);expect(spy).toHaveBeenCalledWith(actor,expect.any(AbortSignal));
    expect(host.querySelector('[data-id="'+lesson.id+'"],[title="'+lesson.id+'"]')).not.toBeNull();
  });

  it('subscription_detail_family_component_gate_prevents_client_call_without_family_read',async()=>{
    const spy=vi.spyOn(client,'familyNames'),f=backend();
    await render(<Subscriptions me={without(me(),'families.read')}/>);
    await click(sub.id);expect(host.textContent).toContain('تفاصيل الاشتراك');
    expect(spy).not.toHaveBeenCalled();
    expect(f.mock.calls.filter(([url])=>urlPath(url).startsWith('/api/families/'))).toHaveLength(0);
    await render(null);const actor=me();await render(<Subscriptions me={actor}/>);await click(sub.id);
    expect(spy).toHaveBeenCalledTimes(1);expect(spy).toHaveBeenCalledWith(actor,sub.family_id,expect.any(AbortSignal));
    expect(host.textContent).toContain(family.children[0]!.name);
  });

  it('subscription_filter_submit_guard_blocks_invalid_limit_before_onApply',async()=>{
    const f=backend(),onApply=vi.fn((q:ReturnType<typeof defaultSubscriptions>)=>{void client.listSubscriptions(me(),q,sig).catch(()=>{});});
    await render(<SubscriptionFilters query={{...defaultSubscriptions(),limit:0}} labels={subLabels} onApply={onApply}/>);
    await submit();
    expect(host.querySelector('[role=alert]')?.textContent).toContain('راجع الفلاتر وحد النتائج.');
    expect(onApply).not.toHaveBeenCalled();expect(f).not.toHaveBeenCalled();
  });

  it('lesson_filter_submit_guard_blocks_invalid_date_range_before_onApply',async()=>{
    const f=backend(),onApply=vi.fn((q:ReturnType<typeof defaultLessons>)=>{void client.listLessons(me(),q,null,sig).catch(()=>{});});
    await render(<LessonFilters query={{...defaultLessons(),from:day,to:day}} labels={lessonLabels} own={false} onApply={onApply}/>);
    await submit();
    expect(host.querySelector('[role=alert]')?.textContent).toContain('راجع التواريخ والفلاتر.');
    expect(onApply).not.toHaveBeenCalled();expect(f).not.toHaveBeenCalled();
  });
});
