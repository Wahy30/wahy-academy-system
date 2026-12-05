import { useState, type FormEvent } from 'react';
import type { Me } from '../../../web/api';
import { ErrorState, LabelSelect, LoadingState } from '../../../web/components';
import { useResource } from '../../../web/useResource';
import { canLoadTeacherUsers, teacherUsers, type TeacherLabels, type Teacher, type Staff } from './client';
import { teacherBody, teacherDraft, teacherMissing, TEACHER_FIELD_LABELS, TEACHER_FIELD_MESSAGES, type TeacherDraft } from './validation';
export function TeacherForm({me,labels,original,busy,onSave,onCancel}:{me:Me;labels:TeacherLabels;original?:Teacher;busy:boolean;onSave:(draft:TeacherDraft,staff:readonly Staff[])=>void;onCancel:()=>void}){
  const [draft,setDraft]=useState(()=>teacherDraft(original)),[invalid,setInvalid]=useState(false);
  // B8-16: الزرار شغال دايمًا؛ بعد الضغط بنطلع اللي ناقص بس، ونروح لأول خانة ناقصة.
  const missing=teacherMissing(draft),fieldMessage=(k:'name'|'gender'|'max_weekly_minutes')=>invalid&&missing.includes(k)?TEACHER_FIELD_MESSAGES[k]:undefined;
  const canLink=canLoadTeacherUsers(me),{resource,reload}=useResource(canLink?'teacher-users':null,s=>teacherUsers(me,s)),staff=resource.status==='ready'?resource.data:[];
  const update=<K extends keyof TeacherDraft,>(k:K,v:TeacherDraft[K])=>setDraft(d=>({...d,[k]:v}));
  const toggle=(k:'subjects'|'languages',v:string)=>update(k,draft[k].includes(v)?draft[k].filter(x=>x!==v):[...draft[k],v]);
  function submit(e:FormEvent){e.preventDefault();if(busy)return;if(missing.length){setInvalid(true);document.getElementById('teacher-'+missing[0])?.focus();return;}if(!teacherBody(draft,original,staff,canLink)){setInvalid(true);return;}if(original&&original.user_id!==null&&draft.user_id!==original.user_id&&!window.confirm(draft.user_id===null?(canLink?'هتفك ربط حساب المستخدم عن ملف المدرس. تقدر تربطه تاني بعدين. تكمّل؟':'هتفك ربط حساب المستخدم عن ملف المدرس. اللي يقدر يربطه تاني هو المالك بس. تكمّل؟'):'هتغيّر الحساب المرتبط بملف المدرس. تكمّل؟'))return;if(original&&draft.active!==original.active&&!window.confirm('تأكيد تغيير حالة نشاط الملف؟'))return;onSave(draft,staff);}
  return <form className="card coordination-form" onSubmit={submit} noValidate><h3>{original?'تعديل ملف المدرس':'إضافة مدرس'}</h3>
    {invalid&&<ErrorState message={missing.length?'فيه خانات لازم تتملى قبل الحفظ: '+missing.map(k=>TEACHER_FIELD_LABELS[k]).join('، ')+'.':'فيه بيانات مش مقبولة. راجع الخانات وجرّب تاني.'}/>}
    <fieldset disabled={busy}><label>اسم المدرس<input id="teacher-name" required maxLength={120} aria-invalid={fieldMessage('name')?true:undefined} value={draft.name} onChange={e=>update('name',e.target.value)}/>{fieldMessage('name')&&<span className="field-error">{fieldMessage('name')}</span>}</label>
    <LabelSelect id="teacher-gender" label="النوع" required value={draft.gender} options={labels.teacher_genders} message={fieldMessage('gender')} onChange={v=>update('gender',v)}/>
    <fieldset><legend>المواد</legend>{labels.teacher_subjects.map(l=><label className="coordination-check" key={l.key}><input type="checkbox" checked={draft.subjects.includes(l.key)} onChange={()=>toggle('subjects',l.key)}/>{l.label}</label>)}</fieldset>
    <fieldset><legend>لغات التدريس</legend>{labels.teacher_languages.map(l=><label className="coordination-check" key={l.key}><input type="checkbox" checked={draft.languages.includes(l.key)} onChange={()=>toggle('languages',l.key)}/>{l.label}</label>)}</fieldset>
    <label>الحد الأسبوعي بالدقائق<input id="teacher-max_weekly_minutes" type="number" required min={1} max={10080} step={1} aria-invalid={fieldMessage('max_weekly_minutes')?true:undefined} value={draft.max_weekly_minutes} onChange={e=>update('max_weekly_minutes',e.target.value)}/>{fieldMessage('max_weekly_minutes')&&<span className="field-error">{fieldMessage('max_weekly_minutes')}</span>}</label>
    <label className="coordination-check"><input type="checkbox" checked={draft.active} onChange={e=>update('active',e.target.checked)}/>نشط</label>
    {original&&original.active!==draft.active&&<p className="hint">{draft.active?'التفعيل بيرفع تعليق الحساب المرتبط بس، لو فيه. الجلسات القديمة المعلقة مش بترجع.':'الإيقاف العادي ممكن يترفض لو فيه حجوزات. استخدم تعليق الطوارئ للضرورة بس.'}</p>}
    {canLink&&<>{resource.status==='loading'&&<LoadingState/>}{resource.status==='error'&&<ErrorState message={resource.message} retry={reload}/>}<label>حساب المدرس<select value={draft.user_id??''} disabled={resource.status!=='ready'} onChange={e=>update('user_id',e.target.value||null)}><option value="">بدون حساب</option>{original?.user_id&&!staff.some(u=>u.id===original.user_id)&&<option value={original.user_id}>الحساب المرتبط حاليًا</option>}{staff.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></label></>}
    {!canLink&&<p className="hint">اختيار حساب جديد للمالك فقط. {original?.user_id?'الملف مرتبط بحساب.':'الملف غير مرتبط بحساب.'}</p>}
    {original?.user_id&&draft.user_id===null&&<p className="hint">لو فيه حجوزات على المدرس، الحفظ هيترفض وهتلاقي السبب هنا.</p>}
    {!canLink&&original?.user_id&&draft.user_id!==null&&<button type="button" className="link" onClick={()=>update('user_id',null)}>فك ربط الحساب</button>}
    {!canLink&&original?.user_id&&draft.user_id===null&&<button type="button" className="link" onClick={()=>update('user_id',original.user_id)}>إبقاء الربط</button>}
    </fieldset><div className="screen-actions"><button className="primary-action" disabled={busy} type="submit">حفظ الملف</button><button type="button" className="link" disabled={busy} onClick={onCancel}>رجوع</button></div></form>;
}
