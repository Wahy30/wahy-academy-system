import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText, FORBIDDEN_TEXT, HttpError, type Me } from '../../../web/api';
import { ErrorState, LoadingState, StatusBadge } from '../../../web/components';
import { formatInstant } from '../../../web/format';
import { useDirectory } from '../../../web/directory';
import type { Teacher } from '../../teachers/ui/client';
import { canLoadConflictTeachers, canResolveConflict, readConflicts, reviewConflict, writeConflict } from './client';
import { conflictRequest, parseConflict } from './validation';
import { conflictReasons, conflictResolutions, conflictStatuses } from './ConflictList';
import { ConflictResolutionForm, resolutionActions, type ResolutionKind } from './ConflictResolutionForm';
import { TimeSide } from './TimeSide';
import type { ConflictAction, ConflictIntent, ConflictResult, ConflictSubscription, LessonConflict } from './types';
type Phase='idle'|'pending'|'uncertain'|'reviewing'|'complete';
const uncertain='نتيجة الحل غير مؤكدة. افتح التضارب تاني وراجع حالته قبل ما تحاول تاني.';
export function useConflictMutation(me:Me){
  const [phase,setPhase]=useState<Phase>('idle'),[message,setMessage]=useState<string|null>(null);
  const lock=useRef<Phase>('idle'),block=useRef<{row:LessonConflict;intent:ConflictIntent;rejected:boolean}|null>(null),mounted=useRef(false),controller=useRef<AbortController|null>(null);
  const transition=(p:Phase)=>{lock.current=p;setPhase(p);};
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;controller.current?.abort();controller.current=null;};},[]);
  const run=useCallback(async(row:LessonConflict,a:ConflictAction,sub?:ConflictSubscription,teachers:readonly Teacher[]=[]):Promise<ConflictResult|null>=>{
    if(!mounted.current||lock.current!=='idle')return null;
    if(!canResolveConflict(me,row)||(a.action==='makeup'&&a.teacher_id!==undefined&&!canLoadConflictTeachers(me,row))){setMessage(FORBIDDEN_TEXT);return null;}
    const now=new Date(),request=conflictRequest(row,a,sub,teachers,now);
    if(!request){setMessage('راجع بيانات الحل.');return null;}
    let safeRow:LessonConflict;try{safeRow=parseConflict(row);}catch{setMessage('راجع بيانات التضارب.');return null;}
    const abort=new AbortController();controller.current=abort;transition('pending');setMessage(null);
    try{
      const result=await writeConflict(me,row,a,abort.signal,sub,teachers,now);
      if(!mounted.current||controller.current!==abort)return null;
      transition('complete');return result;
    }catch(e){
      if(!mounted.current||controller.current!==abort)return null;
      // Retain no submitted note or raw exception. Only known HTTP rejection may unlock after unchanged read.
      const rejected=e instanceof HttpError&&e.status>=400&&e.status<500;
      block.current={row:safeRow,intent:request.intent,rejected};transition('uncertain');setMessage(rejected?errorText(e):uncertain);return null;
    }finally{if(controller.current===abort)controller.current=null;}
  },[me]);
  const review=useCallback(async():Promise<ConflictResult|null>=>{
    const b=block.current;if(!mounted.current||!b||lock.current!=='uncertain')return null;
    const abort=new AbortController();controller.current=abort;transition('reviewing');setMessage(null);
    try{
      const result=await reviewConflict(me,b.row,b.intent,abort.signal);
      if(!mounted.current||controller.current!==abort)return null;
      if(result.match){block.current=null;transition('complete');return result.match;}
      if(b.rejected&&result.unchanged){block.current=null;transition('idle');setMessage('تمت مراجعة التضارب. راجع المدخلات قبل محاولة جديدة.');return null;}
      transition('uncertain');setMessage(uncertain);return null;
    }catch{
      if(mounted.current&&controller.current===abort){transition('uncertain');setMessage(uncertain);}return null;
    }finally{if(controller.current===abort)controller.current=null;}
  },[me]);
  return {run,review,phase,message,locked:phase!=='idle',busy:phase==='pending'||phase==='reviewing'};
}
export function ConflictDetail({me,conflict:c,onBack,onSaved}:{me:Me;conflict:LessonConflict;onBack:()=>void;onSaved:(r:ConflictResult)=>void}){
  const [kind,setKind]=useState<ResolutionKind|null>(null),mutation=useConflictMutation(me),dir=useDirectory(me,[]);
  if(!readConflicts(me))return null;
  const teacherName=dir.teacher(c.teacher_id);
  const allowed=canResolveConflict(me,c);
  async function submit(a:ConflictAction,sub?:ConflictSubscription,teachers?:readonly Teacher[]){if(!allowed||a.action!==kind)return;const result=await mutation.run(c,a,sub,teachers);if(result)onSaved(result);}
  async function review(){const result=await mutation.review();if(result)onSaved(result);}
  return <section className="card"><button type="button" className="link" disabled={mutation.locked} onClick={onBack}>رجوع للتضاربات</button><h3>تفاصيل التضارب</h3><dl className="sub-details">
    <dt>الاشتراك</dt><dd data-id={c.subscription_id}>اشتراك مسجل (الرقم الداخلي مخفي)</dd><dt>المدرس</dt><dd data-id={c.teacher_id}>{teacherName?<bdi dir="auto">{teacherName}</bdi>:<span className="muted">اسم المدرس مش متاح</span>}</dd><dt>الموعد الأصلي (القاهرة)</dt><dd><TimeSide side={c.cairo}/></dd><dt>المدة بالدقائق</dt><dd>{c.duration_min}</dd><dt>السبب</dt><dd>{conflictReasons[c.reason_key]}</dd><dt>الحالة</dt><dd><StatusBadge>{conflictStatuses[c.status]}</StatusBadge></dd><dt>تاريخ الحل</dt><dd>{formatInstant(c.resolved_at,undefined,'لسه ما اتحلتش')}</dd><dt>طريقة الحل</dt><dd>{c.resolution_key?conflictResolutions[c.resolution_key]:'لسه ما اتحلتش'}</dd>{c.resolved_lesson_id&&<><dt>الحصة الناتجة</dt><dd data-id={c.resolved_lesson_id}>تم إنشاء حصة بديلة</dd></>}</dl>
    {allowed&&!kind&&<div className="screen-actions">{resolutionActions.map(([k,label])=><button type="button" key={k} disabled={mutation.locked} onClick={()=>setKind(k)}>{label}</button>)}</div>}
    {allowed&&kind&&<ConflictResolutionForm key={kind} me={me} conflict={c} kind={kind} locked={mutation.locked} onSubmit={(a,s,t)=>void submit(a,s,t)} onCancel={()=>setKind(null)}/>}
    {mutation.message&&<ErrorState message={mutation.message}/>} {mutation.busy&&<LoadingState/>}
    {mutation.phase==='uncertain'&&<button type="button" onClick={()=>void review()}>مراجعة التضارب من النظام</button>}</section>;
}
