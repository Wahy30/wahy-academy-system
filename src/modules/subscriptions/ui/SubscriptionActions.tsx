import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText, FORBIDDEN_TEXT, HttpError, type Me } from '../../../web/api';
import type { Teacher } from '../../teachers/ui/client';
import { ErrorState, LoadingState } from '../../../web/components';
import { PauseForm } from './PauseForm';
import { ResumeForm } from './ResumeForm';
import { StopForm } from './StopForm';
import { canLifecycle, canLoadRereserve, reviewLifecycle, writeLifecycle, bookingSnapshot, canChangeSubscription, canOverrideCapacity, reviewBooking, writeSubscription } from './client';
import { bookingPlan, lifecycleRequest } from './validation';
import type { LifecycleAction, LifecycleIntent, LifecycleKind, LifecycleResult, SubscriptionLabels, BookingDraft, BookingFamily, BookingPlan, BookingResult, Package, Subscription } from './types';
type Phase='idle'|'pending'|'uncertain'|'rejected'|'reviewing'|'complete';
type ReviewBlock={plan:BookingPlan;before:string[];phase:'uncertain'|'rejected'};
const uncertain='نتيجة العملية غير مؤكدة. راجع اشتراكات الطفل قبل أي محاولة تانية.';
export function useBookingMutation(me:Me){
  const [phase,setPhase]=useState<Phase>('idle'),[message,setMessage]=useState<string|null>(null);
  const lock=useRef<Phase>('idle'),block=useRef<ReviewBlock|null>(null),mounted=useRef(false),controller=useRef<AbortController|null>(null);
  const transition=(p:Phase)=>{lock.current=p;setPhase(p);};
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;controller.current?.abort();controller.current=null;};},[]);
  const run=useCallback(async(d:BookingDraft,f:BookingFamily,t:Teacher,p:Package,old?:Subscription):Promise<BookingResult|null>=>{
    if(!mounted.current||lock.current!=='idle')return null;
    const now=new Date(),plan=bookingPlan(d,f,t,p,canOverrideCapacity(me),old,now);
    if(!plan){setMessage('راجع بيانات الاشتراك والجدول.');return null;}
    const abort=new AbortController();controller.current=abort;transition('pending');setMessage(null);
    let before:string[]|null=null;
    try{
      const snapshot=await bookingSnapshot(me,plan.child_id,abort.signal);
      if(!mounted.current||controller.current!==abort)return null;
      if(snapshot.limitReached){transition('idle');setMessage('قائمة الطفل وصلت لحد النتائج. مش ممكن نتحقق بأمان من العملية.');return null;}
      before=snapshot.rows.map(s=>s.id);
      if(old&&!snapshot.rows.some(s=>s.id===old.id&&s.status==='active'&&s.updated_at===old.updated_at)){transition('idle');setMessage('الاشتراك اتغير. ارجع للتفاصيل وحدّث البيانات.');return null;}
      const result=await writeSubscription(me,d,f,t,p,abort.signal,old,now);
      if(!mounted.current||controller.current!==abort)return null;
      if(before.includes(result.subscription.id))throw new Error('Existing subscription acknowledgement');
      transition('complete');return result;
    }catch(e){
      if(!mounted.current||controller.current!==abort)return null;
      if(before===null){transition('idle');setMessage(errorText(e));return null;}
      if(e instanceof HttpError&&e.status===409&&e.safeConflictMessage){transition('idle');setMessage(errorText(e));return null;} // رفض معروف السبب: مفيش كتابة حصلت، الزرار يفضل شغال
      const next=e instanceof HttpError&&e.status>=400&&e.status<500?'rejected':'uncertain';
      block.current={plan,before,phase:next};transition(next);setMessage(next==='rejected'?errorText(e):uncertain);return null;
    }finally{if(controller.current===abort)controller.current=null;}
  },[me]);
  const review=useCallback(async():Promise<Subscription|null>=>{
    const b=block.current;if(!mounted.current||!b||lock.current!==b.phase)return null;
    const abort=new AbortController();controller.current=abort;transition('reviewing');setMessage(null);
    try{
      const result=await reviewBooking(me,b.plan,b.before,abort.signal);
      if(!mounted.current||controller.current!==abort)return null;
      if(result.match){block.current=null;transition('complete');return result.match;}
      const unchanged=b.plan.replaces_subscription_id===null||result.rows.some(s=>s.id===b.plan.replaces_subscription_id&&s.status==='active'&&s.updated_at===b.plan.expected_updated_at);
      // Only a known rejection + complete read + no newly seen rows allows another explicit submit.
      if(b.phase==='rejected'&&result.complete&&unchanged&&result.rows.every(s=>b.before.includes(s.id))){block.current=null;transition('idle');setMessage('تمت مراجعة القائمة. ممكن تبدأ محاولة جديدة بعد مراجعة المدخلات.');return null;}
      transition(b.phase);setMessage(uncertain);return null;
    }catch{
      if(mounted.current&&controller.current===abort){transition(b.phase);setMessage(uncertain);}
      return null;
    }finally{if(controller.current===abort)controller.current=null;}
  },[me]);
  return {run,review,phase,message,locked:phase!=='idle',busy:phase==='pending'||phase==='reviewing'};
}

type LifecycleBlock={row:Subscription;intent:LifecycleIntent;phase:'uncertain'|'rejected'};
const lifecycleUncertain='نتيجة العملية غير مؤكدة. افتح الاشتراك تاني وراجع حالته قبل ما تحاول تاني.';
export function useLifecycleMutation(me:Me){
  const [phase,setPhase]=useState<Phase>('idle'),[message,setMessage]=useState<string|null>(null);
  const lock=useRef<Phase>('idle'),block=useRef<LifecycleBlock|null>(null),mounted=useRef(false),controller=useRef<AbortController|null>(null);
  const transition=(p:Phase)=>{lock.current=p;setPhase(p);};
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;controller.current?.abort();controller.current=null;};},[]);
  const run=useCallback(async(row:Subscription,action:LifecycleAction,teacher?:Teacher):Promise<LifecycleResult|null>=>{
    if(!mounted.current||lock.current!=='idle')return null;
    if(!canLifecycle(me,row,action.kind)||(action.kind==='rereserve'&&!canLoadRereserve(me,row))){setMessage(FORBIDDEN_TEXT);return null;}
    const now=new Date(),request=lifecycleRequest(row,action,canOverrideCapacity(me),teacher,now);
    if(!request){setMessage('راجع بيانات الاشتراك.');return null;}
    const abort=new AbortController();controller.current=abort;transition('pending');setMessage(null);
    try{
      const result=await writeLifecycle(me,row,action,abort.signal,teacher,now);
      if(!mounted.current||controller.current!==abort)return null;
      transition('complete');return result;
    }catch(e){
      if(!mounted.current||controller.current!==abort)return null;
      const next=e instanceof HttpError&&e.status>=400&&e.status<500?'rejected':'uncertain';
      // Store only immutable identifying fields and the note-free intent, never the submitted note.
      const safeRow={...row};delete safeRow.pause_note;delete safeRow.stop_note;
      block.current={row:safeRow,intent:request.intent,phase:next};transition(next);setMessage(next==='rejected'?errorText(e):lifecycleUncertain);return null;
    }finally{if(controller.current===abort)controller.current=null;}
  },[me]);
  const review=useCallback(async():Promise<LifecycleResult|null>=>{
    const b=block.current;if(!mounted.current||!b||lock.current!==b.phase)return null;
    const abort=new AbortController();controller.current=abort;transition('reviewing');setMessage(null);
    try{
      const result=await reviewLifecycle(me,b.row,b.intent,abort.signal);
      if(!mounted.current||controller.current!==abort)return null;
      if(result.match){block.current=null;transition('complete');return {subscription:result.match};}
      if(b.phase==='rejected'&&result.unchanged){block.current=null;transition('idle');setMessage('تمت مراجعة الاشتراك. ممكن تبدأ محاولة جديدة بعد مراجعة البيانات.');return null;}
      transition(b.phase);setMessage(lifecycleUncertain);return null;
    }catch{
      if(mounted.current&&controller.current===abort){transition(b.phase);setMessage(lifecycleUncertain);}
      return null;
    }finally{if(controller.current===abort)controller.current=null;}
  },[me]);
  return {run,review,phase,message,locked:phase!=='idle',busy:phase==='pending'||phase==='reviewing'};
}
const lifecycleOptions=[['pause','إيقاف مؤقت'],['resume','رجوع من الإيقاف المؤقت'],['rereserve','إعادة حجز المكان'],['stop','إيقاف نهائي']] as const;
export function SubscriptionActions({me,subscription,onChange,onLifecycle}:{me:Me;subscription:Subscription;onChange:()=>void;onLifecycle?:(kind:LifecycleKind)=>void}){
  const change=canChangeSubscription(me,subscription),choices=lifecycleOptions.filter(([kind])=>canLifecycle(me,subscription,kind));
  if(!change&&!choices.length)return null;
  return <section className="card"><h3>إجراءات الاشتراك</h3><div className="screen-actions">{change&&<button type="button" className="primary-action" onClick={onChange}>تغيير الاشتراك</button>}{onLifecycle&&choices.map(([kind,label])=><button type="button" key={kind} onClick={()=>onLifecycle(kind)}>{label}</button>)}</div>{change&&<p className="hint">التغيير بيقفل الاشتراك القديم وينشئ اشتراك جديد، من غير تعديل الحصص الماضية.</p>}</section>;
}
export function LifecycleEditor({me,subscription,kind,labels,onCancel,onSaved}:{me:Me;subscription:Subscription;kind:LifecycleKind;labels:SubscriptionLabels;onCancel:()=>void;onSaved:(r:LifecycleResult)=>void}){
  const mutation=useLifecycleMutation(me);
  if(!canLifecycle(me,subscription,kind))return <><ErrorState message="الإجراء مش متاح لحسابك أو لحالة الاشتراك."/><button type="button" onClick={onCancel}>رجوع</button></>;
  async function submit(a:LifecycleAction,t?:Teacher){if(a.kind!==kind||!canLifecycle(me,subscription,kind))return;const result=await mutation.run(subscription,a,t);if(result)onSaved(result);}
  async function review(){const result=await mutation.review();if(result)onSaved(result);}
  const props={locked:mutation.locked,onCancel,onSubmit:(a:LifecycleAction,t?:Teacher)=>void submit(a,t)};
  return <section className="card"><h3>{lifecycleOptions.find(([k])=>k===kind)?.[1]}</h3>
    {kind==='pause'?<PauseForm {...props}/>:kind==='stop'?<StopForm {...props} labels={labels}/>:<ResumeForm {...props} me={me} subscription={subscription} labels={labels}/>}
    {mutation.message&&<ErrorState message={mutation.message}/>} {mutation.busy&&<LoadingState/>}
    {(mutation.phase==='uncertain'||mutation.phase==='rejected')&&<button type="button" onClick={()=>void review()}>مراجعة الاشتراك من النظام</button>}</section>;
}
