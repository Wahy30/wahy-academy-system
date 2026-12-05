// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { useState, type FormEvent } from 'react';
import type { Me } from '../../../web/api';
import type { TaskScope } from '../../../contracts/types';
import { CairoDateTimeField } from '../../../web/components';
import { cairoDateTimeInput, cairoInputToUtc } from '../../../web/format';
import { AssigneeField, FamilyField, TeacherField } from './TaskFields';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';
import { scopeLabels, validAssignee, validInstant, validCreate, type TaskChange, type TaskCreate, type TaskView } from './client';

export function TaskCreateForm({me,busy,onSubmit,onCancel}:{me:Me;busy:boolean;onSubmit:(input:TaskCreate)=>void;onCancel:()=>void}){
  const [scope,setScope]=useState<TaskScope>('family'),[type,setType]=useState<TaskCreate['type_key']>('next_step');
  const [family,setFamily]=useState(''),[teacher,setTeacher]=useState(''),[assignee,setAssignee]=useState(me.user.id),[when,setWhen]=useState('');
  const due=cairoInputToUtc(when);
  const body:TaskCreate={scope,type_key:type,family_id:scope==='family'?family:null,teacher_id:scope==='teacher'?teacher:null,assignee_id:assignee,due_at:due??''};
  const valid=validCreate(body);
  // B8-13: أول شرط ناقص بس، بسبب واحد وخطوة واحدة.
  const reason = scope==='family'&&!family ? 'اختار الأسرة المتعلقة بالمهمة.'
    : scope==='teacher'&&!teacher ? 'اختار المدرس المتعلق بالمهمة.'
    : !validAssignee(assignee) ? 'اختار المسؤول عن المهمة.'
    : !when ? 'حدد موعد التنفيذ.'
    : !validInstant(body.due_at) ? 'الموعد مش صالح بتوقيت القاهرة.'
    : !valid ? (type==='followup'&&scope!=='family'?'نوع «متابعة» للأسرة بس، غيّر النوع أو النطاق.':'اختار الأسرة أو المدرس من القائمة تاني.')
    : null;
  function changeScope(next:TaskScope){
    setScope(next);setType('next_step');setFamily('');setTeacher('');setAssignee(me.user.id);
  }
  function submit(e:FormEvent){
    e.preventDefault();if(!busy&&valid)onSubmit(body);
  }
  return <form noValidate className="card sales-form" aria-label="إنشاء مهمة" onSubmit={submit} autoComplete="off">
    <h3>بيانات المهمة</h3>
    <fieldset disabled={busy}>
      <div className="sales-fields">
        <label>نطاق المهمة<select value={scope} onChange={e=>changeScope(e.target.value as TaskScope)}>
          <option value="family">{scopeLabels.family}</option><option value="teacher">{scopeLabels.teacher}</option><option value="system">{scopeLabels.system}</option>
        </select></label>
        <label>نوع المهمة<select value={type} onChange={e=>{setType(e.target.value as TaskCreate['type_key']);setFamily('');}}>
          <option value="next_step">الخطوة الجاية</option>{scope==='family'&&<option value="followup">متابعة</option>}
        </select></label>
        {scope==='family'&&<FamilyField key={type} me={me} value={family} onChange={setFamily} busy={busy} contact={type==='followup'}/>}
        {scope==='teacher'&&<TeacherField me={me} value={teacher} onChange={setTeacher} busy={busy}/>}
        <CairoDateTimeField label="موعد المهمة بتوقيت القاهرة" value={when} onChange={setWhen} required/>
        <AssigneeField me={me} scope={scope} value={assignee} onChange={setAssignee} busy={busy}/>
      </div>
    </fieldset>
    {when&&!due&&<p role="alert">الموعد مش صالح بتوقيت القاهرة.</p>}
    <p className="hint">المهام المرتبطة بالفواتير والتجارب والإنذارات بتتولد من السيستم، مش من شاشة الإنشاء اليدوي.</p>
    {reason && <DisabledReason id="task-create-reason">{reason}</DisabledReason>}
    <div className="screen-actions">
      <button className="primary-action" type="submit" disabled={busy||!valid} {...reasonAttrs(reason, 'task-create-reason')}>{busy?'الطلب قيد المراجعة…':'إنشاء المهمة'}</button>
      <button className="link" type="button" disabled={busy} onClick={onCancel}>إلغاء الإنشاء</button>
    </div>
  </form>;
}
interface ActionProps {
  me:Me;row:TaskView;action:TaskChange['kind'];busy:boolean;onSubmit:(change:TaskChange)=>void;onCancel:()=>void;
}
export function TaskActionForm({me,row,action,busy,onSubmit,onCancel}:ActionProps){
  const originalWhen=cairoDateTimeInput(row.due_at);
  const [assignee,setAssignee]=useState(''),[when,setWhen]=useState(originalWhen);
  const due=cairoInputToUtc(when),validAssigneeChange=validAssignee(assignee)&&assignee!==row.assignee_id;
  const valid=action==='complete'||(action==='assign'?validAssigneeChange:validInstant(due)&&due!==row.due_at&&when!==originalWhen);
  const titles={complete:'تأكيد إتمام المهمة',assign:'تغيير المسؤول',reschedule:'إعادة جدولة المهمة'};
  function submit(e:FormEvent){
    e.preventDefault();if(busy||!valid)return;
    if(action==='complete')onSubmit({kind:'complete'});
    else if(action==='assign')onSubmit({kind:'assign',assignee_id:assignee});
    else if(due)onSubmit({kind:'reschedule',due_at:due});
  }
  return <form noValidate className="card sales-form" aria-label={titles[action]} onSubmit={submit}>
    <h3>{titles[action]}</h3>
    {action==='complete'&&<p>تأكيد إن المهمة اتنفذت. الإجراء بيغير حالة المهمة فقط، ومبيغيرش حالة الأسرة أو الاشتراك.</p>}
    {action==='assign'&&<AssigneeField me={me} scope={row.scope} value={assignee} onChange={setAssignee} busy={busy}/>}
    {action==='reschedule'&&<div className="sales-fields">
      <CairoDateTimeField label="الموعد الجديد بتوقيت القاهرة" value={when} onChange={setWhen} disabled={busy} required/>
      {when&&!due&&<p role="alert">الموعد مش صالح بتوقيت القاهرة.</p>}
    </div>}
    <div className="screen-actions">
      <button className="primary-action" type="submit" disabled={busy||!valid}>{busy?'جاري الحفظ…':action==='complete'?'تأكيد الإتمام':'حفظ التعديل'}</button>
      <button className="link" type="button" disabled={busy} onClick={onCancel}>إلغاء التعديل</button>
    </div>
  </form>;
}
