import { useEffect, useState, type FormEvent } from 'react';
import type { Me } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { ErrorState, LoadingState, EmptyState } from '../../../web/components';
import { localDate, CAIRO_TZ } from '../../../shared/time';
import { getTeacherProfile, type Teacher } from '../../teachers/ui/client';
import { TRIAL_MIN_MINUTES, TRIAL_MAX_MINUTES, SLOTS_DEFAULT_DAYS, SLOTS_MAX_DAYS } from '../keys';
import { bookingFamily, getSlots, type BookingFamily, type Selection, type SlotQuery, type Trial } from './client';
import { familyOpen, placement, slotKey, validSlotQuery } from './validation';
import { FamilyChildPicker } from './FamilyChildPicker';
import { TrialSlots } from './TrialSlots';
export function BookingForm({me,teachers,old,knownFamily,busy,refreshToken,onSave,onCancel}:{me:Me;teachers:readonly Teacher[];old?:Trial;knownFamily:BookingFamily|null;busy:boolean;refreshToken:number;onSave:(family:BookingFamily|null,childId:string,selection:Selection,teacher:Teacher)=>void;onCancel:()=>void}){
  const [familyId,setFamilyId]=useState(''),[childId,setChildId]=useState(''),[teacherId,setTeacherId]=useState(old?.teacher_id??''),[duration,setDuration]=useState(old?String(old.duration_min):''),[from,setFrom]=useState(''),[days,setDays]=useState(String(SLOTS_DEFAULT_DAYS)),[query,setQuery]=useState<SlotQuery|null>(null),[start,setStart]=useState(''),[invalid,setInvalid]=useState(false),[revision,setRevision]=useState(0);
  const familyRead=useResource(!old&&familyId?'booking-family:'+familyId:null,s=>bookingFamily(me,familyId,s)),teacherRead=useResource(teacherId?'booking-teacher:'+teacherId:null,s=>getTeacherProfile(me,teacherId,s));
  const family=old?knownFamily:familyRead.resource.status==='ready'?familyRead.resource.data:null;
  const teacher=teacherRead.resource.status==='ready'?teacherRead.resource.data.teacher:null,zone=teacherRead.resource.status==='ready'?teacherRead.resource.data.availability[0]?.tz??CAIRO_TZ:null;
  const chosenFrom=from||(zone?localDate(new Date(),zone):'');
  const {resource,reload}=useResource(query?slotKey(query)+':'+revision:null,s=>getSlots(me,query!,null,family,s));
  function clearSlots(){setQuery(null);setStart('');setInvalid(false);}
  useEffect(()=>{setStart('');setRevision(r=>r+1);},[refreshToken]);
  const canSearch=!!teacher&&teacher.active&&!!teacher.user_id&&(!!old||!!family&&familyOpen(family)&&!!childId&&family.children.some(c=>c.id===childId));
  function search(e:FormEvent){e.preventDefault();if(busy||!canSearch)return;
    const q:SlotQuery={teacher_id:teacherId,from:chosenFrom,days:Number(days),duration_min:Number(duration),...(family&&familyOpen(family)?{family_id:family.id}:old?.client?{client_tz:old.client.tz}:{})};
    if(duration===''||!validSlotQuery(q)){setInvalid(true);clearSelection();return;}
    setInvalid(false);setStart('');setQuery(q);setRevision(r=>r+1);reload();
  }
  function clearSelection(){setQuery(null);setStart('');}
  const selection=query&&resource.status==='ready'&&start&&query.family_id===(family&&familyOpen(family)?family.id:undefined)?{query,result:resource.data,starts_at:start}:null;
  const ready=!!selection&&!!placement(selection,new Date())&&canSearch;
  function save(){if(busy||!ready||!selection||!teacher)return;onSave(family,old?.child_id??childId,selection,teacher);}
  const eligible=teachers.filter(t=>t.active&&!!t.user_id);
  return <section className="card trial-form"><h3>{old?'إعادة حجز تجربة':'حجز تجربة جديدة'}</h3>
    {old?<p className="hint">إعادة الحجز للطفل نفسه فقط. التجربة الأصلية المحجوزة تبقى مؤجلة، وعدم الحضور يفضل مسجل. المدة والمدرس الحاليين ظاهرين وقابلين للتغيير.</p>:<><FamilyChildPicker me={me} familyId={familyId} childId={childId} family={family} busy={busy} onFamily={id=>{setFamilyId(id);setChildId('');clearSlots();}} onChild={id=>{setChildId(id);clearSlots();}}/>{familyRead.resource.status==='loading'&&<LoadingState/>}{familyRead.resource.status==='error'&&<ErrorState message={familyRead.resource.message} retry={familyRead.reload}/>}</>}
    <form noValidate className="trial-form" onSubmit={search}><fieldset disabled={busy}><label>المدرس<select required value={teacherId} onChange={e=>{setTeacherId(e.target.value);setFrom('');clearSlots();}}><option value="">اختار المدرس</option>{old&&teacherId===old.teacher_id&&!eligible.some(t=>t.id===teacherId)&&<option value={teacherId}>المدرس الحالي (ممكن مايكونش متاح)</option>}{eligible.map(t=><option dir="auto" key={t.id} value={t.id}>{t.name}</option>)}</select></label>
      {teacherRead.resource.status==='loading'&&<LoadingState/>}{teacherRead.resource.status==='error'&&<ErrorState message={teacherRead.resource.message} retry={teacherRead.reload}/>}
      {teacher&&!teacher.active&&<EmptyState message="المدرس الحالي مش نشط."/>}
      <label>مدة التجربة بالدقائق<input type="number" min={TRIAL_MIN_MINUTES} max={TRIAL_MAX_MINUTES} step={1} required value={duration} onChange={e=>{setDuration(e.target.value);clearSlots();}}/></label>
      <label>من تاريخ أوقات التدريس المتاحة<input type="date" required value={chosenFrom} onChange={e=>{setFrom(e.target.value);clearSlots();}}/></label><p className="hint">بداية البحث حسب منطقة إتاحة المدرس: <span dir="ltr">{zone??'مش محدد'}</span></p>
      <label>عدد أيام البحث<input type="number" required min={1} max={SLOTS_MAX_DAYS} value={days} onChange={e=>{setDays(e.target.value);clearSlots();}}/></label>
      <button className="primary-action" type="submit" disabled={!canSearch||duration===''}>عرض المواعيد الفاضية</button>
    </fieldset></form>
    {invalid&&<ErrorState message="راجع المدرس والمدة وتاريخ البحث."/>}{resource.status==='loading'&&<LoadingState/>}{resource.status==='error'&&<ErrorState message={resource.message} retry={()=>{setStart('');setRevision(r=>r+1);reload();}}/>}
    {resource.status==='ready'&&query&&<TrialSlots key={slotKey(query)+':'+revision} result={resource.data} duration={query.duration_min} selected={start} busy={busy} onSelect={setStart}/>}
    <div className="screen-actions"><button type="button" className="primary-action" disabled={busy||!ready} onClick={save}>{old?'تأكيد إعادة الحجز':'تأكيد الحجز'}</button><button type="button" className="link" disabled={busy} onClick={onCancel}>رجوع</button></div>
  </section>;
}
