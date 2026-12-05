import { useState } from 'react';
import { SearchInput, useDebouncedValue } from '../../../web/search';
import { permissionScope } from '../../../web/access';
import type { Me } from '../../../web/api';
import { NameText, DataTable, EmptyState, ErrorState, FilterBar, LoadingState, PageHeader, StatusBadge } from '../../../web/components';
import { useMutation } from '../../../web/useMutation';
import { LABELS_STALE_MS, useResource } from '../../../web/useResource';
import { labelFor } from '../../../web/labels';
import { deleteAvailability, getMyTeacher, getTeacherProfile, listTeachers, readTeachers, saveAvailability, saveTeacher, suspendTeacher, teacherLabels, writeAvailability, writeTeachers, type Profile, type Staff, type Slot } from './client';
import { TeacherProfile } from './TeacherProfile';
import { TeacherForm } from './TeacherForm';
import type { TeacherDraft, SlotDraft } from './validation';
type View={kind:'list'|'create'|'mine'}|{kind:'profile';id:string};
export function Teachers({me}:{me:Me}){
  const own=permissionScope(me,'teachers.read')==='own',allowed=readTeachers(me),writer=writeTeachers(me);
  const [view,setView]=useState<View>(()=>({kind:own?'mine':'list'})),[active,setActive]=useState(''),[nameInput,setNameInput]=useState(''),[reviewing,setReviewing]=useState(false),[notice,setNotice]=useState(''),[revision,setRevision]=useState(0);
  const mutation=useMutation(),busy=mutation.pending||mutation.uncertain;
  const labels=useResource(allowed?'teacher-labels':null,teacherLabels,LABELS_STALE_MS);
  // بحث الاسم بالكومبوننت المشترك — على السيرفر على كل المدرسين.
  const search=useDebouncedValue(nameInput.trim());
  const list=useResource(allowed&&(view.kind==='list'||(view.kind==='create'&&reviewing))?JSON.stringify(['teachers',active,search]):null,s=>listTeachers(me,active,s,search));
  const detail=useResource(allowed&&view.kind==='mine'?'mine':allowed&&view.kind==='profile'?'teacher:'+view.id:null,s=>view.kind==='mine'?getMyTeacher(me,s):getTeacherProfile(me,view.kind==='profile'?view.id:'',s));
  const current=detail.resource.status==='ready'?detail.resource.data:null, catalogs=labels.resource.status==='ready'?labels.resource.data:null;
  function navigate(v:View){if(busy)return;setNotice('');setView(v);setRevision(r=>r+1);}
  async function submit(operation:(signal:AbortSignal)=>Promise<Profile>){
    if(mutation.uncertain||mutation.pending)return;
    const result=await mutation.run(operation);
    if(result.status==='success'){
      setNotice('اتحفظ.');setRevision(r=>r+1);
      if(view.kind==='create'){setView({kind:'profile',id:result.data.teacher.id});}
      else detail.reload();
      list.reload();
    }else if(result.status==='error'&&result.code==='conflict'){
      setNotice('');setRevision(r=>r+1);detail.reload();list.reload();
    }else if(result.status==='uncertain'){setNotice('');setReviewing(false);setRevision(r=>r+1);}else if(result.status==='error'){setRevision(r=>r+1);}
  }
  function save(draft:TeacherDraft,staff:readonly Staff[]){if(!writer)return;if(view.kind==='create')void submit(s=>saveTeacher(me,draft,staff,s));else if(current)void submit(s=>saveTeacher(me,draft,staff,s,current.teacher));}
  function saveSlot(draft:SlotDraft,slot?:Slot){if(!current||!writeAvailability(me,current.teacher) )return;void submit(s=>saveAvailability(me,current,draft,s,slot));}
  function deleteSlot(slot:Slot){if(!current||!writeAvailability(me,current.teacher) )return;void submit(s=>deleteAvailability(me,current,slot,s));}
  function suspend(reason:string,note:string){if(!current||!writer )return;void submit(s=>suspendTeacher(me,current.teacher,reason,note,s));}
  function review(){if(!mutation.uncertain||mutation.pending)return;setReviewing(true);setRevision(r=>r+1);if(view.kind==='create'){setActive('');list.reload();}else detail.reload();}
  const reviewed=reviewing&&(view.kind==='create'?list.resource.status==='ready':detail.resource.status==='ready');
  if(!allowed)return <p role="alert">الصفحة مش متاحة لحسابك.</p>;
  return <section className="coordination-teachers"><PageHeader title="المدرسين" action={view.kind==='list'&&writer?<button type="button" className="primary-action" disabled={busy} onClick={()=>navigate({kind:'create'})}>إضافة مدرس</button>:undefined}/>
    {notice&&<p role="status">{notice}</p>}{mutation.message&&<ErrorState message={mutation.message}/>}
    {mutation.uncertain&&<><p className="hint">راجع البيانات من النظام قبل أي محاولة جديدة. لو الإجراء اتنفذ فعلًا، متكررهوش.</p><button type="button" onClick={review}>مراجعة البيانات من النظام</button>{reviewed&&<button type="button" onClick={()=>{mutation.resetAfterReview();setReviewing(false);if(view.kind==='create')setView({kind:'list'});}}>راجعت البيانات، السماح بالتعديل</button>}</>}
    {view.kind!=='list'&&!own&&<button type="button" className="link" disabled={busy} onClick={()=>navigate({kind:'list'})}>رجوع للمدرسين</button>}
    {labels.resource.status==='loading'&&<LoadingState/>}{labels.resource.status==='error'&&<ErrorState message={labels.resource.message} retry={labels.reload}/>}
    {catalogs&&view.kind==='list'&&<><FilterBar><SearchInput label="بحث بالاسم" value={nameInput} onChange={setNameInput} disabled={busy} placeholder="اكتب اسم المدرس"/><label>الحالة<select value={active} disabled={busy} onChange={e=>setActive(e.target.value)}><option value="">كل الحالات</option><option value="true">نشط</option><option value="false">غير نشط</option></select></label><button type="button" className="link" disabled={busy} onClick={list.reload}>تحديث البيانات</button></FilterBar>
      {list.resource.status==='loading'&&<LoadingState/>}{list.resource.status==='error'&&<ErrorState message={list.resource.message} retry={list.reload}/>}
      {list.resource.status==='ready'&&(()=>{const rows=list.resource.data;return <>{list.resource.data.length>=500&&<p className="hint">القائمة بتعرض أول 500 نتيجة بس. البحث بيشمل كل المدرسين.</p>}{rows.length===0?<EmptyState/>:<DataTable label="قائمة المدرسين" mobileCards><thead><tr><th>المدرس</th><th>المواد</th><th>الحالة</th><th>الملف</th></tr></thead><tbody>{rows.map(t=><tr key={t.id}><td data-label="المدرس"><NameText>{t.name}</NameText></td><td data-label="المواد">{t.subjects.map(k=>labelFor(catalogs.teacher_subjects,k)).join('، ')||'غير محدد'}</td><td data-label="الحالة"><StatusBadge>{t.active?'نشط':'غير نشط'}</StatusBadge></td><td data-label="الملف"><button type="button" className="link" disabled={busy} onClick={()=>navigate({kind:'profile',id:t.id})}>فتح الملف</button></td></tr>)}</tbody></DataTable>}</>;})()}</>}
    {labels.resource.status==='ready'&&view.kind==='create'&&writer&&<><TeacherForm key={revision} me={me} labels={labels.resource.data} busy={busy} onSave={save} onCancel={()=>navigate({kind:'list'})}/>{reviewing&&list.resource.status==='loading'&&<LoadingState/>}{reviewing&&list.resource.status==='error'&&<ErrorState message={list.resource.message} retry={review}/>}
    {reviewing&&list.resource.status==='ready'&&<section className="card"><h3>راجع المدرسين المسجلين</h3>{list.resource.data.length>=500&&<p className="hint">النتائج محدودة. لو الملف ما ظهرش، ده مش معناه إن الحفظ فشل.</p>}{list.resource.data.map(t=><p key={t.id}><NameText>{t.name}</NameText></p>)}</section>}</>}
    {(view.kind==='profile'||view.kind==='mine')&&<><button type="button" className="link" disabled={busy} onClick={()=>{setRevision(r=>r+1);detail.reload();}}>تحديث الملف</button>{detail.resource.status==='loading'&&<LoadingState/>}{detail.resource.status==='error'&&<ErrorState message={detail.resource.message} retry={mutation.uncertain?review:detail.reload}/>}
    {current&&labels.resource.status==='ready'&&<TeacherProfile key={current.teacher.id+':'+revision} me={me} profile={current} labels={labels.resource.data} busy={busy} onSave={save} onSlotSave={saveSlot} onSlotDelete={deleteSlot} onSuspend={suspend}/>}</>}
  </section>;
}
