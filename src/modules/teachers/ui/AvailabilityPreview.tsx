import { useState, type FormEvent } from 'react';
import { useResource } from '../../../web/useResource';
import { DataTable, EmptyState, ErrorState, LoadingState } from '../../../web/components';
import type { Me } from '../../../web/api';
import { clock12Text, formatDate } from '../../../web/format';
import { isIanaZone, isIsoDate, localDate } from '../../../shared/time';
import { DEFAULT_AVAILABILITY_TZ, OCCURRENCES_DEFAULT_DAYS, OCCURRENCES_MAX_DAYS } from '../keys';
import { getOccurrences, inTeacherScope, type LocalSide, type Profile } from './client';
function TimeSide({side}:{side:LocalSide}){return <>{formatDate(side.date)} <span dir="ltr">{clock12Text(side.start)} – {clock12Text(side.end)}</span>{side.end_date!==side.date&&<> · {formatDate(side.end_date)}</>}</>;}
export function AvailabilityPreview({me,profile}:{me:Me;profile:Profile}){
  const [from,setFrom]=useState(()=>localDate(new Date(),profile.availability[0]?.tz??DEFAULT_AVAILABILITY_TZ)),[days,setDays]=useState(String(OCCURRENCES_DEFAULT_DAYS)),[tz,setTz]=useState(''),[query,setQuery]=useState<{from:string;days:number;tz:string}|null>(null),[invalid,setInvalid]=useState(false);
  const {resource,reload}=useResource(query&&inTeacherScope(me,profile.teacher)?JSON.stringify(query):null,s=>getOccurrences(me,profile.teacher,query!.from,query!.days,query!.tz,s));
  function submit(e:FormEvent){e.preventDefault();const n=Number(days);if(!isIsoDate(from)||!Number.isInteger(n)||n<1||n>OCCURRENCES_MAX_DAYS||(tz&&!isIanaZone(tz))){setInvalid(true);return;}setInvalid(false);setQuery({from,days:n,tz});reload();}
  return <section className="card"><h3>معاينة أوقات التدريس المتاحة الفعلية</h3><p className="hint">التواريخ حسب توقيت المدرس. أوقات التدريس المتاحة مش المواعيد الفاضية للحجز. مدة العرض 7 أيام افتراضيًا من النظام.</p>
    {!profile.teacher.active?<EmptyState message="المدرس مش نشط، ومفيش مواعيد إتاحة فعلية."/>:<><form noValidate className="screen-filters" onSubmit={submit}><label>من تاريخ<input type="date" required value={from} onChange={e=>{setFrom(e.target.value);setQuery(null);}}/></label><label>عدد الأيام<input type="number" min={1} max={OCCURRENCES_MAX_DAYS} required value={days} onChange={e=>{setDays(e.target.value);setQuery(null);}}/></label><label>توقيت الأسرة (اختياري)<input dir="ltr" maxLength={64} placeholder="America/New_York" value={tz} onChange={e=>{setTz(e.target.value);setQuery(null);}}/></label><button className="primary-action" type="submit">عرض أوقات التدريس المتاحة</button></form>
    {invalid&&<ErrorState message="راجع التاريخ وعدد الأيام والمنطقة الزمنية."/>}{resource.status==='loading'&&<LoadingState/>}{resource.status==='error'&&<ErrorState message={resource.message} retry={reload}/>}
    {resource.status==='ready'&&(resource.data.length===0?<EmptyState message="مفيش إتاحة في الفترة المحددة."/>:<DataTable label="أوقات التدريس المتاحة الفعلية"><thead><tr><th>توقيت المدرس</th><th>توقيت القاهرة</th><th>توقيت الأسرة</th></tr></thead><tbody>{resource.data.map(o=><tr key={o.starts_at+':'+o.ends_at}><td><TimeSide side={o.teacher}/> ({o.teacher.tz})</td><td><TimeSide side={o.cairo}/></td><td>{o.client?<><TimeSide side={o.client}/> ({o.client.tz})</>:'غير محدد'}</td></tr>)}</tbody></DataTable>)}</>}
  </section>;
}
