// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { useState } from 'react';
import type { Me } from '../../../web/api';
import { permissionScope } from '../../../web/access';
import { scopeFor } from '../../../contracts/permissions';
import type { TaskScope } from '../../../contracts/types';
import { isUlid } from '../../../shared/ulid';
import { ErrorState, LoadingState } from '../../../web/components';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';
import { useResource } from '../../../web/useResource';
import { canLoadStaff, staffList, listFamilies, inFamilyScope } from '../../families/ui/client';
import { listTeachers } from '../../teachers/ui/client';
import { validAssignee } from './client';

interface FieldProps {me:Me;value:string;onChange:(value:string)=>void;busy:boolean}
interface Choice {id:string;name:string}
function ChoiceSelect({label,choices,value,onChange,busy}:{label:string;choices:Choice[];value:string;onChange:(v:string)=>void;busy:boolean}){
  return <label>{label}<select value={choices.some(c=>c.id===value)?value:''} disabled={busy} onChange={e=>{if(e.target.value)onChange(e.target.value);}}>
    <option value="">اختار من القائمة</option>
    {choices.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
  </select></label>;
}
export function AssigneeField({me,scope,value,onChange,busy}:FieldProps&{scope:TaskScope}){
  const allowed=canLoadStaff(me);
  const {resource,reload}=useResource(allowed?'task-staff':null,s=>staffList(me,s));
  const candidates=resource.status==='ready'?resource.data.filter(u=>u.active&&validAssignee(u.id)&&scopeFor(u.role,'tasks.read')!==null&&(scope==='family'||u.role!=='sales')&&(scope!=='system'||['owner','admin'].includes(u.role))):[];
  return <div className="task-field-group">
    {allowed&&resource.status==='ready'&&<ChoiceSelect label="اختيار المسؤول" choices={candidates} value={value} onChange={onChange} busy={busy}/>}
    {allowed&&resource.status==='loading'&&<LoadingState/>}
    {allowed&&resource.status==='error'&&<ErrorState message={resource.message} retry={busy?undefined:reload}/>}
    <label>مرجع حساب المسؤول<input dir="ltr" autoComplete="off" maxLength={128} value={value} disabled={busy} onChange={e=>onChange(e.target.value.trim())}/></label>
    <button className="link" type="button" disabled={busy} onClick={()=>onChange(me.user.id)}>اختيار حسابي</button>
    {!allowed&&<p className="hint">استخدم مرجع حساب الموظف أو اختار حسابك. صلاحية دليل المستخدمين زي ما هي.</p>}
    <p className="hint">السيستم بيتحقق من نشاط الحساب وصلاحية استلام المهمة.</p>
  </div>;
}
export function FamilyField({me,value,onChange,busy,contact}:FieldProps&{contact:boolean}){
  const [cursors,setCursors]=useState<string[]>([]),cursor=cursors.at(-1);
  const {resource,reload}=useResource(permissionScope(me,'families.read')==='all'?JSON.stringify(['task-families',cursor??null]):null,s=>listFamilies(me,{stage:'',phone:'',cursor},s));
  const choices=resource.status==='ready'?resource.data.families.filter(f=>isUlid(f.id)&&inFamilyScope(me,f)&&(!contact||!f.contact_opt_out)).map(f=>({id:f.id,name:f.parent_name??'أسرة بدون اسم'})):[];
  return <div className="task-field-group">
    {resource.status==='loading'&&<LoadingState/>}
    {resource.status==='error'&&<ErrorState message={resource.message} retry={busy?undefined:reload}/>}
    {resource.status==='ready'&&<>
      <ChoiceSelect label="اختيار الأسرة" choices={choices} value={value} onChange={onChange} busy={busy}/>
      <div className="screen-actions">
        <button type="button" className="link" disabled={busy||!cursors.length} {...reasonAttrs(busy ? 'الطلب شغال دلوقتي.' : !cursors.length ? 'دي أول صفحة.' : null, 'task-families-prev')} onClick={()=>setCursors(c=>c.slice(0,-1))}>الأسر السابقة</button>
        <button type="button" className="link" disabled={busy||!resource.data.next_cursor} {...reasonAttrs(busy ? 'الطلب شغال دلوقتي.' : !resource.data.next_cursor ? 'مفيش أسر تانية في البحث ده.' : null, 'task-families-next')} onClick={()=>{const next=resource.data.next_cursor;if(next)setCursors(c=>[...c,next]);}}>عرض المزيد</button>
        {busy ? <DisabledReason id="task-families-prev">الطلب شغال دلوقتي.</DisabledReason> : !cursors.length ? <DisabledReason id="task-families-prev">دي أول صفحة.</DisabledReason> : null}
        {!busy && !resource.data.next_cursor && <DisabledReason id="task-families-next">مفيش أسر تانية في البحث ده.</DisabledReason>}
      </div>
    </>}
    <label>مرجع الأسرة<input dir="ltr" value={value} disabled={busy} autoComplete="off" maxLength={26} onChange={e=>onChange(e.target.value.trim())}/></label>
    {contact&&<p className="hint">مهام التواصل مش متاحة للأسر اللي طلبت عدم التواصل.</p>}
  </div>;
}
export function TeacherField({me,value,onChange,busy}:FieldProps){
  const {resource,reload}=useResource(permissionScope(me,'teachers.read')==='all'?'task-teachers':null,s=>listTeachers(me,'',s));
  const choices=resource.status==='ready'?resource.data.filter(t=>isUlid(t.id)).map(t=>({id:t.id,name:t.name})):[];
  return <div className="task-field-group">
    {resource.status==='loading'&&<LoadingState/>}
    {resource.status==='error'&&<ErrorState message={resource.message} retry={busy?undefined:reload}/>}
    {resource.status==='ready'&&<ChoiceSelect label="اختيار المدرس" choices={choices} value={value} onChange={onChange} busy={busy}/>}
    <label>مرجع المدرس<input dir="ltr" value={value} disabled={busy} autoComplete="off" maxLength={26} onChange={e=>onChange(e.target.value.trim())}/></label>
  </div>;
}
