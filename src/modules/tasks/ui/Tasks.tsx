// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { useRef, useState } from 'react';
import type { Me } from '../../../web/api';
import { accessKey, canOpenPage, permissionScope } from '../../../web/access';
import { isUlid } from '../../../shared/ulid';
import { DataTable, EmptyState, ErrorState, FilterBar, LoadingState, PageHeader, StatusBadge } from '../../../web/components';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';
import { formatInstant } from '../../../web/format';
import { useResource } from '../../../web/useResource';
import { useMutation } from '../../../web/useMutation';
import { canReadTasks, canWriteTasks, canChangeTask, createTask, changeTask, getTask, listTasks, scopeLabels, statusLabels, taskLabel, type TaskChange, type TaskCreate, type TaskFilters, type TaskView } from './client';
import { TaskActionForm, TaskCreateForm } from './TaskForms';

const unavailable='مش متاح';
// TASKS.md:181 — reference cadence only, not fabricated family-specific dates or history.
const FOLLOWUP_DAYS=['1','3','7','14','30'] as const;
const due=(value:string)=>formatInstant(value);
const assignee=(row:TaskView,me:Me)=>row.assignee_id===me.user.id?'أنا':row.assignee_id==='role:coordinator'?'طابور التنسيق':row.assignee_id==='role:admin'?'طابور الإدارة':row.assignee_id?(row.assignee_name??'مسؤول محدد'):unavailable;
// Gemini 150: اسم الأسرة ظاهر في القائمة والتفاصيل؛ «أسرة بدون اسم» زي قائمة الأسر، و«غير مرتبطة بأسرة» لمهمة مدرس أو نظام (D2 — المعيار غياب الربط scope مش غياب الاسم، رِلي المنسق 2:41:30 م).
const familyName=(row:TaskView)=>row.family_name??(row.scope==='family'?'أسرة بدون اسم':'مش مرتبطة بأسرة');

function TaskTable({rows,me,onOpen}:{rows:TaskView[];me:Me;onOpen?:(id:string)=>void}){
  if(!rows.length)return <EmptyState/>;
  return <DataTable label="قائمة المهام" mobileCards>
    <thead><tr><th>المهمة</th><th>الأسرة</th><th>النطاق</th><th>الموعد (القاهرة)</th><th>المسؤول</th><th>الحالة</th></tr></thead>
    <tbody>{rows.map(row=><tr key={row.id}>
      <td data-label="المهمة">{onOpen?<button type="button" className="link" onClick={()=>onOpen(row.id)}>{taskLabel(row)}</button>:taskLabel(row)}</td>
      <td data-label="الأسرة">{familyName(row)}</td>
      <td data-label="النطاق">{scopeLabels[row.scope]??unavailable}</td>
      <td data-label="الموعد (القاهرة)">{due(row.due_at)}</td>
      <td data-label="المسؤول">{assignee(row,me)}</td>
      <td data-label="الحالة"><StatusBadge>{statusLabels[row.status]??unavailable}</StatusBadge></td>
    </tr>)}</tbody>
  </DataTable>;
}
function TaskList({me,onOpen}:{me:Me;onOpen:(id:string)=>void}){
  const [status,setStatus]=useState<TaskFilters['status']>('open'),[scope,setScope]=useState<TaskFilters['scope']>(''),[cursors,setCursors]=useState<string[]>([]);
  const cursor=cursors.at(-1);
  const {resource,reload}=useResource(canReadTasks(me)?JSON.stringify([status,scope,cursor??null]):null,s=>listTasks(me,{status,scope,cursor},s));
  return <>
    <FilterBar>
      <label>حالة المهمة<select value={status} onChange={e=>{setStatus(e.target.value as TaskFilters['status']);setCursors([]);}}>
        <option value="open">مفتوحة</option><option value="done">مكتملة</option><option value="cancelled">ملغاة</option><option value="all">كل الحالات</option>
      </select></label>
      <label>نطاق المهمة<select value={scope} onChange={e=>{setScope(e.target.value as TaskFilters['scope']);setCursors([]);}}>
        <option value="">كل المهام المتاحة</option><option value="family">أسرة</option>
        {me.user.role!=='sales'&&<option value="teacher">مدرس</option>}
        {['owner','admin'].includes(me.user.role)&&<option value="system">السيستم</option>}
      </select></label>
      <button type="button" className="link" onClick={reload}>تحديث المهام</button>
    </FilterBar>
    {resource.status==='loading'&&<LoadingState/>}
    {resource.status==='error'&&<ErrorState message={resource.message} retry={reload}/>}
    {resource.status==='ready'&&<>
      {resource.data.total!==undefined&&<p className="hint" role="status">الإجمالي بالفلتر الحالي: {new Intl.NumberFormat('ar-EG-u-nu-latn').format(resource.data.total)} مهمة.</p>}
      <TaskTable rows={resource.data.rows} me={me} onOpen={onOpen}/>
      <div className="screen-actions task-pagination">
        <button type="button" className="link" disabled={!cursors.length} {...reasonAttrs(!cursors.length ? 'دي أول صفحة.' : null, 'tasks-prev-reason')} onClick={()=>setCursors(c=>c.slice(0,-1))}>السابقة</button>
        <span>صفحة {new Intl.NumberFormat('ar-EG-u-nu-latn').format(cursors.length+1)}</span>
        <button type="button" disabled={!resource.data.next_cursor} {...reasonAttrs(!resource.data.next_cursor ? 'مفيش صفحة تالية.' : null, 'tasks-next-reason')} onClick={()=>{const next=resource.data.next_cursor;if(next)setCursors(c=>[...c,next]);}}>التالية</button>
        {!cursors.length && <DisabledReason id="tasks-prev-reason">دي أول صفحة.</DisabledReason>}
        {!resource.data.next_cursor && <DisabledReason id="tasks-next-reason">مفيش صفحة تالية.</DisabledReason>}
      </div>
    </>}
  </>;
}
function TaskDetail({me,id,onBack,onOpenFamily}:{me:Me;id:string;onBack:()=>void;onOpenFamily:(id:string)=>void}){
  const {resource,reload}=useResource(canReadTasks(me)?id:null,s=>getTask(me,id,s));
  const mutation=useMutation(),[action,setAction]=useState<TaskChange['kind']|null>(null),[notice,setNotice]=useState<string|null>(null),[failed,setFailed]=useState(false),[reviewing,setReviewing]=useState(false);
  const busy=mutation.pending||mutation.uncertain;
  function refresh(){if(busy)return;setAction(null);setNotice(null);reload();}
  async function submit(change:TaskChange){
    if(resource.status!=='ready'||!canChangeTask(me,resource.data)||mutation.uncertain||action!==change.kind)return;
    const row=resource.data;setNotice(null);setFailed(false);
    const result=await mutation.run(signal=>changeTask(me,row,change,crypto.randomUUID(),signal));
    if(result.status==='success'){setAction(null);setNotice('اتحفظت المهمة.');reload();}
    if(result.status==='error'){
      setNotice(result.message);setFailed(true);
      if(['conflict','not_found','forbidden'].includes(result.code)){setAction(null);reload();}
    }
  }
  return <>
    <div className="screen-actions">
      <button className="link" type="button" disabled={mutation.pending} onClick={onBack}>رجوع للمهام</button>
      <button className="link" type="button" disabled={busy} onClick={refresh}>تحديث التفاصيل</button>
    </div>
    {notice&&<p className={failed?'error':'note'} role={failed?'alert':'status'}>{notice}</p>}
    {mutation.uncertain&&<ErrorState message={mutation.message??'نتيجة العملية مش مؤكدة.'}/>}
    {mutation.uncertain&&!reviewing&&<button type="button" onClick={()=>{setAction(null);setReviewing(true);reload();}}>مراجعة البيانات من السيستم</button>}
    {mutation.uncertain&&reviewing&&resource.status==='ready'&&<button type="button" onClick={()=>{mutation.resetAfterReview();setReviewing(false);}}>راجعت البيانات، السماح بالتعديل</button>}
    {resource.status==='loading'&&<LoadingState/>}
    {resource.status==='error'&&<ErrorState message={resource.message} retry={mutation.pending?undefined:reload}/>}
    {resource.status==='ready'&&(()=>{
      const row=resource.data,writable=canChangeTask(me,row);
      return <>
        <section className="card">
          <div className="screen-heading"><h3>{taskLabel(row)}</h3><StatusBadge>{statusLabels[row.status]}</StatusBadge></div>
          <dl className="sales-details">
            <div><dt>الأسرة</dt><dd>{familyName(row)}</dd></div>
            <div><dt>النطاق</dt><dd>{scopeLabels[row.scope]}</dd></div>
            <div><dt>الموعد (القاهرة)</dt><dd>{due(row.due_at)}</dd></div>
            <div><dt>المسؤول</dt><dd>{assignee(row,me)}</dd></div>
          </dl>
          {isUlid(row.family_id)&&canOpenPage(me,'families')&&<div className="task-family-link">
            <button type="button" className="link" disabled={mutation.pending} onClick={()=>onOpenFamily(row.family_id!)}>فتح ملف الأسرة</button>
            {!!permissionScope(me,'families.write')&&!!permissionScope(me,'families.phones.read')&&<p className="hint">لتسجيل طلب عدم التواصل، استخدم الإجراء الموجود في ملف الأسرة.</p>}
          </div>}
          {writable?<div className="screen-actions">
            <button type="button" className="primary-action" disabled={busy} onClick={()=>setAction('complete')}>إتمام المهمة</button>
            <button type="button" disabled={busy} onClick={()=>setAction('reschedule')}>إعادة الجدولة</button>
            <button type="button" disabled={busy} onClick={()=>setAction('assign')}>تغيير المسؤول</button>
          </div>:<p className="hint">{row.status==='open'?'التعديل مش متاح للمهمة دي أو لحسابك.':'المهمة مقفولة ومينفعش تتعدل.'}</p>}
        </section>
        {writable&&action&&<TaskActionForm key={action+':'+row.version} me={me} row={row} action={action} busy={busy} onSubmit={c=>void submit(c)} onCancel={()=>setAction(null)}/>}
        {row.type_key==='followup'&&row.scope==='family'&&<section className="card" aria-label="دورة المتابعة المرجعية">
          <h3>دورة المتابعة المرجعية</h3>
          <p className="hint">الأيام المحددة في خطة العمل، مش سجل تنفيذ الأسرة ولا مواعيد محجوزة.</p>
          <div className="task-cadence">{FOLLOWUP_DAYS.map(day=><div key={day}><span>اليوم</span><strong>{day}</strong></div>)}</div>
          <p className="hint">سجل تنفيذ الدورة ومواعيدها الفعلية: {unavailable}</p>
        </section>}
      </>;
    })()}
  </>;
}
type CreateCommand={body:TaskCreate;key:string};
function CreateTaskScreen({me,onCreated,onBack}:{me:Me;onCreated:(id:string)=>void;onBack:()=>void}){
  const mutation=useMutation(),command=useRef<CreateCommand|null>(null),lock=useRef(false);
  const [needsReview,setNeedsReview]=useState(false),[reviewing,setReviewing]=useState(false),[message,setMessage]=useState<string|null>(null);
  const {resource,reload}=useResource(reviewing&&command.current?JSON.stringify(['review-task-create',command.current.key]):null,s=>listTasks(me,{status:'all',scope:command.current?.body.scope??''},s));
  const busy=mutation.pending||needsReview||mutation.uncertain;
  async function send(c:CreateCommand,retry=false){
    if(!canWriteTasks(me)||lock.current||(!retry&&busy))return;
    lock.current=true;setMessage(null);
    try{
      if(retry)mutation.resetAfterReview();
      const result=await mutation.run(s=>createTask(me,c.body,c.key,s));
      if(result.status==='success'){command.current=null;onCreated(result.data.task_id);}
      else if(result.status==='uncertain'){
        setNeedsReview(true);setReviewing(false);setMessage(result.message);
      }else if(result.status==='error'){
        setMessage(result.message);
        // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
        // A definitive error means the request did not apply: release the form instead of replaying the same rejected payload.
        command.current=null;
        if(retry){setNeedsReview(false);setReviewing(false);}
      }
    }finally{lock.current=false;}
  }
  function submit(body:TaskCreate){
    if(busy||lock.current||!canWriteTasks(me))return;
    const c={body:{...body},key:crypto.randomUUID()};command.current=c;void send(c);
  }
  function retry(){
    if(!needsReview||!reviewing||resource.status!=='ready'||mutation.pending||!command.current)return;
    void send(command.current,true);
  }
  return <>
    {message&&<ErrorState message={message}/>}
    {needsReview&&<section className="card" aria-label="مراجعة طلب الإنشاء">
      <h3>مراجعة طلب الإنشاء</h3>
      <p>ممكن تكون المهمة اتعملت فعلاً. بيانات الطلب ومفتاحه محفوظين في الشاشة الحالية لمنع إنشاء مهمة مكررة.</p>
      {!reviewing&&<button type="button" disabled={mutation.pending} onClick={()=>setReviewing(true)}>مراجعة قائمة المهام</button>}
      {reviewing&&resource.status==='loading'&&<LoadingState/>}
      {reviewing&&resource.status==='error'&&<ErrorState message={resource.message} retry={reload}/>}
      {reviewing&&resource.status==='ready'&&<>
        <p className="hint">أول صفحة من المهام في نفس النطاق. عدم ظهور المهمة هنا مش دليل إن الطلب فشل.</p>
        <TaskTable rows={resource.data.rows} me={me}/>
        <button className="primary-action" type="button" disabled={mutation.pending} onClick={retry}>راجعت القائمة، إعادة نفس الطلب</button>
      </>}
      <p className="hint">متعملش طلب جديد لنفس المهمة قبل ما تتأكد من نتيجة الطلب الحالي.</p>
    </section>}
    <TaskCreateForm me={me} busy={busy} onSubmit={submit} onCancel={onBack}/>
  </>;
}
type Screen={kind:'list'}|{kind:'create'}|{kind:'detail';id:string};
function TaskWorkspace({me,onOpenFamily}:{me:Me;onOpenFamily:(id:string)=>void}){
  const [screen,setScreen]=useState<Screen>({kind:'list'});
  const back=()=>setScreen({kind:'list'}),open=(id:string)=>{if(isUlid(id))setScreen({kind:'detail',id});};
  const title=screen.kind==='detail'?'تفاصيل المهمة':screen.kind==='create'?'إنشاء مهمة جديدة':'المهام';
  return <section className="task-workspace">
    <PageHeader title={title} action={screen.kind==='list'&&canWriteTasks(me)?<button className="primary-action" type="button" onClick={()=>setScreen({kind:'create'})}>مهمة جديدة</button>:undefined}>
      <p className="hint">متابعة المهام ومواعيدها حسب صلاحيات حسابك.</p>
    </PageHeader>
    {screen.kind==='list'&&<TaskList me={me} onOpen={open}/>}
    {screen.kind==='detail'&&<TaskDetail key={screen.id} me={me} id={screen.id} onBack={back} onOpenFamily={onOpenFamily}/>}
    {screen.kind==='create'&&canWriteTasks(me)&&<CreateTaskScreen me={me} onCreated={open} onBack={back}/>}
  </section>;
}
export function Tasks({me,onOpenFamily}:{me:Me;onOpenFamily:(id:string)=>void}){
  return canReadTasks(me)?<TaskWorkspace key={me.user.id+':'+accessKey(me)} me={me} onOpenFamily={onOpenFamily}/>:<p role="alert">الصفحة مش متاحة لحسابك.</p>;
}
