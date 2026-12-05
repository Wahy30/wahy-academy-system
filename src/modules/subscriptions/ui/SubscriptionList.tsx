import { useState, type FormEvent } from 'react';
import type { Me } from '../../../web/api';
import { DataTable, EmptyState, ErrorState, FilterBar, StatusBadge, ltrIsolate } from '../../../web/components';
import { formatDate } from '../../../web/format';
import { useDirectory } from '../../../web/directory';
import { labelFor } from '../../../web/labels';
import { LIST_LIMIT_MAX, SUBSCRIPTION_STATUS_KEYS } from '../keys';
import { MoneyDisplay } from './MoneyDisplay';
import { seeMoney } from './client';
import { validSubscriptionQuery } from './validation';
import type { Limited, Subscription, SubscriptionLabels, SubscriptionQuery } from './types';
export function SubscriptionFilters({me,query,labels,onApply}:{me?:Me;query:SubscriptionQuery;labels:SubscriptionLabels;onApply:(q:SubscriptionQuery)=>void}){
  const teachers=useDirectory(me,[]).teacherList();
  const [draft,setDraft]=useState(query),[invalid,setInvalid]=useState(false);
  function update<K extends keyof SubscriptionQuery>(k:K,v:SubscriptionQuery[K]){setDraft(d=>({...d,[k]:v}));}
  function submit(e:FormEvent){e.preventDefault();if(!validSubscriptionQuery(draft)){setInvalid(true);return;}setInvalid(false);onApply(draft);}
  return <form noValidate onSubmit={submit}><FilterBar><label>الحالة<select value={draft.status} onChange={e=>update('status',e.target.value)}><option value="">كل الحالات</option>{SUBSCRIPTION_STATUS_KEYS.map(k=><option key={k} value={k}>{labelFor(labels.subscription_statuses,k)}</option>)}</select></label>
    <label>حجز المكان<select value={draft.pause_reservation_state} onChange={e=>update('pause_reservation_state',e.target.value)}><option value="">الكل</option><option value="held">محجوز</option><option value="released">اتحرر</option></select></label>
    {teachers.length>0?<label>المدرس<select value={draft.teacher_id} onChange={e=>update('teacher_id',e.target.value)}><option value="">كل المدرسين</option>{teachers.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}{draft.teacher_id&&!teachers.some(t=>t.id===draft.teacher_id)&&<option value={draft.teacher_id}>المدرس المختار مش في القايمة</option>}</select></label>:<label>معرف المدرس<input dir="ltr" value={draft.teacher_id} onChange={e=>update('teacher_id',e.target.value)}/></label>}{(['child_id','family_id'] as const).map((k,i)=><label key={k}>{['معرف الطفل','معرف الأسرة'][i]}<input dir="ltr" value={draft[k]} onChange={e=>update(k,e.target.value)}/></label>)}
    <label>حد النتائج<input type="number" min={1} max={LIST_LIMIT_MAX} value={draft.limit} onChange={e=>update('limit',Number(e.target.value))}/></label><button type="submit" className="primary-action">عرض النتائج</button></FilterBar>{invalid&&<ErrorState message="راجع الفلاتر وحد النتائج."/>}</form>;
}
export function SubscriptionList({me,data,labels,onOpen}:{me:Me;data:Limited<Subscription>;labels:SubscriptionLabels;onOpen:(id:string)=>void}){
  const names=useDirectory(me,data.rows.map(s=>s.family_id));
  // بند 4 Dec 2026: «معروض X من Y» من إجمالي السيرفر، والفلاتر بتحكم على الكل.
  const shown=data.rows.length, total=data.total;
  return <>{total!==undefined&&total>shown&&<p role="status" className="hint">معروض {ltrIsolate(`${shown ? '1' : '0'}-${shown} / ${total}`)} اشتراك بالفلتر الحالي. ضيّق الفلاتر أو زوّد حد النتائج لعرض الباقي.</p>}{total===undefined&&data.limitReached&&<p role="status" className="hint">تم الوصول لحد النتائج: {shown ? 'معروض أول ' + shown + ' صف بس، و' : ''}ممكن فيه صفوف تانية مش ظاهرة. ضيّق الفلاتر أو زوّد حد النتائج.</p>}{!data.rows.length?<EmptyState/>:<DataTable mobileCards label="قائمة الاشتراكات"><thead><tr><th>الطالب</th><th>المدرس</th><th>الباقة</th><th>الحالة</th><th>البداية</th><th>النهاية</th>{seeMoney(me)&&<th>المبلغ المتفق عليه</th>}<th>رقم الاشتراك</th></tr></thead><tbody>{data.rows.map(s=>{const child=names.child(s.family_id,s.child_id),family=names.family(s.family_id),teacher=names.teacher(s.teacher_id),openLabel='فتح اشتراك '+(child??'غير متاح')+(s.package?' — '+labelFor(labels.packages,s.package.key):'');return <tr key={s.id}>
    <td data-label="الطالب">{child?<><span className="cell-main"><bdi>{child}</bdi></span>{family?.parent_name&&<span className="cell-sub">أسرة <bdi>{family.parent_name}</bdi></span>}</>:<span className="muted" data-label="طفل" data-id={s.child_id}>غير متاح</span>}</td>
    <td data-label="المدرس">{teacher?<bdi>{teacher}</bdi>:<span className="muted" data-label="مدرس" data-id={s.teacher_id}>غير متاح</span>}</td>
    <td data-label="الباقة">{s.package?labelFor(labels.packages,s.package.key):'غير متاح'}</td><td data-label="الحالة"><StatusBadge>{labelFor(labels.subscription_statuses,s.status)}</StatusBadge></td><td data-label="البداية">{formatDate(s.start_date)}</td><td data-label="النهاية">{s.end_date?formatDate(s.end_date):'مفتوح'}</td>{seeMoney(me)&&<td data-label="المبلغ المتفق عليه"><MoneyDisplay me={me} amount={s.agreed_amount} currency={s.currency}/></td>}
    <td data-label="رقم الاشتراك"><button type="button" className="link ref-link" data-id={s.id} title={openLabel} aria-label={openLabel} onClick={()=>onOpen(s.id)}>فتح الاشتراك</button></td></tr>;})}</tbody></DataTable>}</>;
}
