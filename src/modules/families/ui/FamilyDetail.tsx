import { FamilyPaymentRequest } from '../../billing/ui/FamilyPaymentRequest';
import { FamilyStatement } from '../../billing/ui/FamilyStatement';
import { FamilyPayLinks } from '../../paylinks/ui/FamilyPayLinks';
import { useEffect, useRef, useState } from 'react';
import type { Me } from '../../../web/api';
import { useResource } from '../../../web/useResource';
import { zoneText } from '../../../web/format';
import { useMutation } from '../../../web/useMutation';
import { NameText, EmptyState, ErrorState, LoadingState, StatusBadge } from '../../../web/components';
import { labelFor, languageLabel, nextStepLabel } from '../../../web/labels';
import { formatInstant } from '../../../web/format';
import { FamilyForm } from './FamilyForm';
import { FamilyContacts } from './FamilyContacts';
import { FamilyChildren } from './FamilyChildren';
import { FamilyQualification } from './FamilyQualification';
import { FamilyPhase2 } from './FamilyPhase2';
import { changeFamily, editFamily, getFamily, readFamilies, seePhones, versioned, PRIORITY_LABELS, type Change, type FamilyLabels } from './client';

export function FamilyDetail({me,id,labels,onBack,onOpenInvoice}:{me:Me;id:string;labels:FamilyLabels;onBack:()=>void;onOpenInvoice?:(invoiceId:string)=>void}){
  const {resource,reload}=useResource(readFamilies(me)?id:null,s=>getFamily(me,id,s));
  const formRef=useRef<HTMLDivElement>(null);
  const mutation=useMutation(),[editing,setEditing]=useState(false),[notice,setNotice]=useState<string|null>(null),[reviewing,setReviewing]=useState(false);
  useEffect(()=>{if(!editing)return;const el=formRef.current;if(!el)return;el.scrollIntoView?.({block:'start',behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});el.querySelector<HTMLElement>('input,select,textarea')?.focus({preventScroll:true});},[editing]);
  async function submit(c:Change){
    if(resource.status!=='ready'||!editFamily(me,resource.data.family)||!seePhones(me)||mutation.uncertain)return;
    const f=resource.data.family;
    setNotice(null);const result=await mutation.run(s=>changeFamily(me,f,c,s));
    if(result.status==='success'){setEditing(false);setNotice('تم الحفظ.');reload();}
    if(result.status==='error'){setNotice(result.message);if(result.code==='conflict'){setEditing(false);reload();}}
  }
  return <section><div className="screen-actions"><button className="link" type="button" disabled={mutation.pending} onClick={onBack}>رجوع للأسر</button><button className="link" type="button" disabled={mutation.pending||mutation.uncertain} onClick={()=>{setNotice(null);setEditing(false);reload();}}>تحديث بطاقة الأسرة</button></div>
    {notice&&<p className="note" role="status">{notice}</p>}
    {mutation.uncertain&&<ErrorState message={mutation.message??'نتيجة العملية غير مؤكدة.'}/>}
    {mutation.uncertain&&!reviewing&&<button type="button" onClick={()=>{setEditing(false);setReviewing(true);reload();}}>مراجعة البيانات من النظام</button>}
    {mutation.uncertain&&reviewing&&resource.status==='ready'&&<button type="button" onClick={()=>{mutation.resetAfterReview();setReviewing(false);}}>راجعت البيانات، السماح بالتعديل</button>}
    {resource.status==='idle'&&<EmptyState message="الصفحة غير متاحة."/>}{resource.status==='loading'&&<LoadingState/>}{resource.status==='error'&&<ErrorState message={resource.message} retry={reload}/>}
    {resource.status==='ready'&&(()=>{const {family:f,contacts,children,qualification_answers,objections}=resource.data,phones=seePhones(me),writable=editFamily(me,f)&&phones,busy=mutation.pending||mutation.uncertain;
      return <><section className="card"><div className="screen-heading"><div><h3><NameText>{f.parent_name??'أسرة بدون اسم'}</NameText></h3><StatusBadge>{labelFor(labels.stages,f.stage_key)}</StatusBadge> {f.anonymized_at&&<StatusBadge>مخفية الهوية</StatusBadge>} {f.out_of_market&&<StatusBadge>خارج السوق</StatusBadge>} {f.contact_opt_out&&<StatusBadge>عدم التواصل</StatusBadge>}</div>{writable&&<button type="button" className="primary-action" disabled={busy} onClick={()=>setEditing(true)}>تعديل الأسرة</button>}</div>
      <dl className="sales-details"><div><dt>المصدر</dt><dd>{labelFor(labels.sources,f.source_key)}</dd></div>{f.priority&&PRIORITY_LABELS[f.priority]&&<div><dt>الأولوية</dt><dd>{PRIORITY_LABELS[f.priority]}</dd></div>}{f.country&&<div><dt>الدولة</dt><dd>{f.country}</dd></div>}<div><dt>المنطقة الزمنية</dt><dd>{f.timezone?zoneText(f.timezone):'غير محددة — تحتاج مراجعة'}</dd></div><div><dt>المسؤول</dt><dd>{f.assignee_id===me.user.id?'حسابي':'موظف آخر'}</dd></div>{f.next_step_at&&<div><dt>متابعة بتوقيت القاهرة</dt><dd>{formatInstant(f.next_step_at)}</dd></div>}{f.timezone&&<div><dt>متابعة بتوقيت الأسرة</dt><dd>{formatInstant(f.next_step_at,f.timezone)}</dd></div>}{phones&&<>{f.email&&<div><dt>البريد الإلكتروني</dt><dd>{f.email}</dd></div>}{f.state_city&&<div><dt>الولاية / المدينة</dt><dd>{f.state_city}</dd></div>}{f.language&&<div><dt>اللغة</dt><dd>{languageLabel(f.language)}</dd></div>}{f.next_step&&<div><dt>الخطوة التالية</dt><dd>{nextStepLabel(f.next_step)}</dd></div>}{f.notes&&<div><dt>الملاحظات</dt><dd>{f.notes}</dd></div>}</>}</dl>
      {writable&&<button type="button" className="link" disabled={busy} onClick={()=>{
        // رجوع الموافقة محتاج دليل بيتسجل في الـ audit (بند التشديد 2).
        if(f.contact_opt_out){const evidence=window.prompt('دليل رجوع الموافقة على التواصل (إجباري):');if(!evidence||!evidence.trim())return;void submit({method:'POST',suffix:'/opt-out',body:versioned(f.updated_at,{opt_out:false,evidence:evidence.trim()})});}
        else if(window.confirm('تسجيل طلب عدم التواصل؟'))void submit({method:'POST',suffix:'/opt-out',body:versioned(f.updated_at,{opt_out:true})});
      }}>{f.contact_opt_out?'السماح بالتواصل':'عدم التواصل'}</button>}
      {writable&&<button type="button" className="link" disabled={busy} onClick={()=>{
        if(f.ads_opt_out){const evidence=window.prompt('دليل رجوع الموافقة على الإعلانات (إجباري):');if(!evidence||!evidence.trim())return;void submit({method:'POST',suffix:'/opt-out',body:versioned(f.updated_at,{opt_out:false,channel:'ads',evidence:evidence.trim()})});}
        else if(window.confirm('استبعاد الأسرة من الإعلانات؟'))void submit({method:'POST',suffix:'/opt-out',body:versioned(f.updated_at,{opt_out:true,channel:'ads'})});
      }}>{f.ads_opt_out?'السماح بالإعلانات':'إيقاف الإعلانات'}</button>}
      </section>{writable&&editing&&<div ref={formRef} className="family-form-anchor"><FamilyForm me={me} labels={labels} original={f} busy={busy} onSave={body=>void submit({method:'PATCH',suffix:'',body})} onCancel={()=>setEditing(false)}/></div>}
      {/* كشف حساب الأسرة (أحمد 5 ديسمبر، المجموعة 1): الفواتير والرصيد على بطاقة الأسرة نفسها. */}
      <FamilyStatement me={me} familyId={f.id} onOpenInvoice={onOpenInvoice}/>
      <FamilyPaymentRequest me={me} family={f}/>
      {!f.anonymized_at&&!f.merged_into_id&&<FamilyPayLinks me={me} familyId={f.id}/>}
      <FamilyContacts contacts={contacts} phones={phones} writable={writable} busy={busy} onChange={c=>void submit(c)}/>
      <FamilyChildren children={children} labels={labels} privateFields={phones} writable={writable} busy={busy} onChange={c=>void submit(c)}/>
      <FamilyQualification answers={qualification_answers} objections={objections} labels={labels} privateFields={phones} writable={writable} busy={busy} onChange={c=>void submit(c)}/>
      <FamilyPhase2 me={me} familyId={f.id} closed={!!f.anonymized_at}/></>;
    })()}
  </section>;
}
