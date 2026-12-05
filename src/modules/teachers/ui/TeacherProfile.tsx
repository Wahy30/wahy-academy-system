import { useState } from 'react';
import type { Me } from '../../../web/api';
import { NameText, StatusBadge } from '../../../web/components';
import { labelFor } from '../../../web/labels';
import { writeAvailability, writeTeachers, type TeacherLabels, type Profile, type Staff, type Slot } from './client';
import { TeacherForm } from './TeacherForm';
import { WeeklyAvailability } from './WeeklyAvailability';
import { AvailabilityPreview } from './AvailabilityPreview';
import { SuspendTeacherDialog } from './SuspendTeacherDialog';
import { TeacherLinkForm } from './TeacherLinkForm';
import type { TeacherDraft, SlotDraft } from './validation';
export function TeacherProfile({me,profile,labels,busy,onSave,onSlotSave,onSlotDelete,onSuspend}:{me:Me;profile:Profile;labels:TeacherLabels;busy:boolean;onSave:(draft:TeacherDraft,staff:readonly Staff[])=>void;onSlotSave:(draft:SlotDraft,slot?:Slot)=>void;onSlotDelete:(slot:Slot)=>void;onSuspend:(reason:string,note:string)=>void}){
  const [editing,setEditing]=useState(false),[suspending,setSuspending]=useState(false);
  const t=profile.teacher,write=writeTeachers(me),availability=writeAvailability(me,t);
  return <><section className="card"><div className="screen-heading"><div><h3><NameText>{t.name}</NameText></h3><StatusBadge>{t.active?'نشط':'غير نشط'}</StatusBadge></div><div className="screen-actions">{write&&<button className="primary-action" type="button" disabled={busy||editing||suspending} onClick={()=>setEditing(true)}>تعديل الملف</button>}{write&&t.active&&<button className="link" type="button" disabled={busy||editing||suspending} onClick={()=>setSuspending(true)}>تعليق الطوارئ</button>}</div></div>
    <dl className="coordination-details"><dt>النوع</dt><dd>{labelFor(labels.teacher_genders,t.gender)}</dd>{t.subjects.length>0&&<><dt>المواد</dt><dd>{t.subjects.map(k=>labelFor(labels.teacher_subjects,k)).join('، ')}</dd></>}{t.languages.length>0&&<><dt>اللغات</dt><dd>{t.languages.map(k=>labelFor(labels.teacher_languages,k)).join('، ')}</dd></>}<dt>الحد الأسبوعي</dt><dd>{t.max_weekly_minutes} دقيقة</dd><dt>الحساب</dt><dd>{t.user_id?'مرتبط':'غير مرتبط'}</dd></dl>
    {!t.active&&<p className="hint">الملف مش نشط. سبب الإيقاف وسجل التعليق مش متاحين دلوقتي.</p>}</section>
    {write&&editing&&<TeacherForm me={me} labels={labels} original={t} busy={busy} onSave={onSave} onCancel={()=>setEditing(false)}/>}
    {write&&t.active&&suspending&&<SuspendTeacherDialog teacher={t} labels={labels} busy={busy} onCancel={()=>setSuspending(false)} onSuspend={onSuspend}/>}
    {availability&&'default_join_url' in profile&&<TeacherLinkForm teacherId={t.id} initial={profile.default_join_url??null} locked={busy||editing||suspending}/>}
    <WeeklyAvailability profile={profile} writable={availability} busy={busy||editing||suspending} onSave={onSlotSave} onDelete={onSlotDelete}/>
    <AvailabilityPreview me={me} profile={profile}/>
  </>;
}
