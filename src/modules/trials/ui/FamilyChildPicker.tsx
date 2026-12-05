// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { useEffect, useState } from 'react';
import { SearchInput, useDebouncedValue } from '../../../web/search';
import type { Me } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { EmptyState, ErrorState, LoadingState } from '../../../web/components';
import { bookingFamilies, type BookingFamily, type FamilyChoice } from './client';
import { familyOpen } from './validation';
const familyLabel=(f:FamilyChoice,all:readonly FamilyChoice[])=>{const n=f.parent_name??'أسرة بدون اسم',same=all.filter(x=>(x.parent_name??'أسرة بدون اسم')===n);if(same.length<2)return n;return n+' ('+(same.indexOf(f)+1)+')';};
export function FamilyChildPicker({me,familyId,childId,family,busy,onFamily,onChild}:{me:Me;familyId:string;childId:string;family:BookingFamily|null;busy:boolean;onFamily:(id:string)=>void;onChild:(id:string)=>void}){
  const [cursors,setCursors]=useState<(string|undefined)[]>([undefined]),[search,setSearch]=useState('');
  // بحث الاسم بالكومبوننت المشترك وعلى السيرفر على كل الأسر.
  const query=useDebouncedValue(search.trim());
  useEffect(()=>{setCursors([undefined]);},[query]);
  const cursor=cursors[cursors.length-1],{resource,reload}=useResource('trial-family-picker:'+(cursor??'')+':'+query,s=>bookingFamilies(me,cursor,s,query));
  const page=resource.status==='ready'?resource.data:null,rows=page?.families??[];
  return <section className="trial-picker"><h3>الأسرة والطفل</h3><p className="hint">الحجز الجديد من الأسر اللي مسموح لحسابك يقراها فقط. البحث على كل الأسر.</p>
    <SearchInput label="بحث عن أسرة" value={search} onChange={setSearch} disabled={busy} placeholder="اكتب اسم الأسرة"/>
    {resource.status==='loading'&&<LoadingState/>}{resource.status==='error'&&<ErrorState message={resource.message} retry={reload}/>}
    {page&&<><label>الأسرة<select required disabled={busy} value={familyId} onChange={e=>onFamily(e.target.value)}><option value="">اختار الأسرة</option>
      {familyId&&!rows.some(f=>f.id===familyId)&&<option dir="auto" value={familyId}>{family ? (family.parent_name??'أسرة بدون اسم') : 'الأسرة المختارة'}</option>}
      {rows.map(f=><option dir="auto" key={f.id} value={f.id}>{familyLabel(f,rows)}</option>)}</select></label>
      <div className="screen-actions"><button type="button" className="link" disabled={busy||cursors.length<=1} onClick={()=>setCursors(c=>c.slice(0,-1))}>السابق</button><button type="button" className="link" disabled={busy||!page.next_cursor} onClick={()=>{const next=page.next_cursor;if(next&&!cursors.includes(next))setCursors(c=>[...c,next]);}}>التالي</button></div>
      {!rows.length&&<EmptyState message={query?'مفيش أسر مطابقة للبحث.':'مفيش أسر في الصفحة دي.'}/>}</>}
    {family&&!familyOpen(family)&&<ErrorState message="الأسرة مقفولة أو مدموجة أو مخفية أو مش مؤهلة للحجز."/>}
    {family&&familyOpen(family)&&<><label>الطفل<select required disabled={busy} value={childId} onChange={e=>onChild(e.target.value)}><option value="">اختار الطفل</option>{family.children.map(c=><option dir="auto" key={c.id} value={c.id}>{c.name}</option>)}</select></label>{!family.children.length&&<EmptyState message="مفيش أطفال مسجلين للأسرة."/>}{family.contact_opt_out&&<p className="hint">الأسرة طلبت عدم التواصل. الحجز مبيبعتش رسايل تلقائية من الشاشة.</p>}</>}
  </section>;
}
