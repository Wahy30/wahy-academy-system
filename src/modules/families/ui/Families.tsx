import { useEffect, useRef, useState } from 'react';
import { SearchInput, useDebouncedValue } from '../../../web/search';
import type { Me } from '../../../web/api';
import { useMutation } from '../../../web/useMutation';
import { LABELS_STALE_MS, useResource } from '../../../web/useResource';
import { NameText, DataTable, EmptyState, ErrorState, FilterBar, LabelSelect, LoadingState, PageHeader, StatusBadge } from '../../../web/components';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';
import { useToolbar, type ViewMode } from '../../../web/shell/ControlPanel';
import { formatInstant, formatInstantShort } from '../../../web/format';
import { labelFor, nextStepLabel } from '../../../web/labels';
import { FamilyForm } from './FamilyForm';
import { FamilyDetail } from './FamilyDetail';
import { autoOpenMatch, createFamily, FAMILY_PAGE_SIZE, familyLabels, inFamilyScope, listFamilies, lostFamilies, lookupPhone, readFamilies, seePhones, writeFamilies, PRIORITY_LABELS, type FamilyLabels } from './client';

function FamilyList({me,labels,onOpen,onCreate,onImport}:{me:Me;labels:FamilyLabels;onOpen:(id:string)=>void;onCreate:()=>void;onImport:()=>void}){
  const phones=seePhones(me),[stage,setStage]=useState(''),[nameInput,setNameInput]=useState(''),[phoneInput,setPhoneInput]=useState(''),[cursors,setCursors]=useState<string[]>([]),[mode,setMode]=useState<ViewMode>('rows');
  const cursor=cursors.at(-1);
  // بحث الاسم والرقم بالكومبوننت المشترك: debounce واحد، والفلترة على السيرفر على كل الأسر.
  const nameSearch=useDebouncedValue(nameInput.trim()),phoneSearch=useDebouncedValue(phones?phoneInput:'');
  useEffect(()=>{setCursors([]);},[stage,nameSearch,phoneSearch]);
  const {resource,reload}=useResource(readFamilies(me)?JSON.stringify([stage,nameSearch,phoneSearch,cursor??null]):null,s=>listFamilies(me,{stage,name:nameSearch,phone:phoneSearch,cursor},s));
  const filtering=!!(stage||nameSearch||phoneSearch);
  // نتيجة واحدة بس هي اللي تفتح لوحدها (قرار ٤/٤) — ممنوع فتح أول نتيجة من قايمة.
  const autoOpened=useRef('');
  useEffect(()=>{
    if(resource.status!=='ready'||!(nameSearch||phoneSearch))return;
    const rows=resource.data.families.filter(f=>inFamilyScope(me,f));
    if(rows.length!==1)return;
    // بحث جزئي بيسيب القايمة المفلترة زي ما هي؛ الفتح لوحده للاسم الكامل أو الرقم الكامل (QA 5 ديسمبر).
    if(!autoOpenMatch(rows[0]!,nameSearch,phoneSearch))return;
    const key=JSON.stringify([stage,nameSearch,phoneSearch,cursor??null]);
    if(autoOpened.current===key)return;
    autoOpened.current=key;onOpen(rows[0]!.id);
  },[resource,me,onOpen,stage,nameSearch,phoneSearch,cursor]);
  const pageData = resource.status==='ready' ? resource.data : null;
  const rowsReady = (pageData?.families ?? []).filter(f=>inFamilyScope(me,f)); // استجابة ناقصة من الـAPI ما تكسرش الصفحة
  const pageNo = cursors.length, pageSize = rowsReady.length || FAMILY_PAGE_SIZE;
  useToolbar({
    actions: <><button type="button" className="primary-action" onClick={onCreate}>إضافة أسرة</button><button type="button" className="billing-secondary" onClick={onImport}>استيراد</button></>,
    search: { label: 'بحث باسم الأسرة أو الطفل', value: nameInput, onChange: setNameInput, placeholder: 'اكتب اسم الأسرة أو الطفل' },
    filters: <><LabelSelect label="المرحلة" value={stage} options={labels.stages} onChange={v=>setStage(v)}/>{phones&&<SearchInput label="بحث برقم التواصل" value={phoneInput} onChange={setPhoneInput} numeric placeholder="اكتب جزء من الرقم"/>}<button type="button" className="link" onClick={reload}>تحديث</button></>,
    grouping: { value: 'none', options: [{ value: 'none', label: 'بدون تجميع' }], onChange: () => {} },
    view: { mode, onChange: setMode },
    pager: { from: pageNo*FAMILY_PAGE_SIZE + 1, to: pageNo*FAMILY_PAGE_SIZE + rowsReady.length, total: pageData?.total, canPrev: cursors.length>0, canNext: !!pageData?.next_cursor, prevReason: cursors.length?null:'دي أول صفحة.', nextReason: pageData?.next_cursor?null:'مفيش صفحة تالية.', onPrev: () => setCursors(c=>c.slice(0,-1)), onNext: () => { const n=pageData?.next_cursor; if(n) setCursors(c=>[...c,n]); } },
  }, JSON.stringify([stage, nameInput, phoneInput, cursors.length, resource.status, rowsReady.length, pageData?.total ?? null, pageData?.next_cursor ?? null, mode]));
  return <>
    {resource.status==='loading'&&<LoadingState/>}{resource.status==='error'&&<ErrorState message={resource.message} retry={reload}/>}
    {resource.status==='ready'&&(()=>{const rows=(resource.data.families ?? []).filter(f=>inFamilyScope(me,f));
      return <>{rows.length===0?<EmptyState message={filtering?'مفيش أسر مطابقة للبحث.':undefined}/>:<div className={mode==='cards'?'families-table force-cards':'families-table'}><DataTable label="الأسر" mobileCards><thead><tr><th>الأسرة</th>{phones&&<th>رقم التواصل</th>}<th>المرحلة</th><th>الأولوية</th>{phones&&<th>الخطوة التالية</th>}<th>المتابعة (القاهرة)</th><th>الحالة</th></tr></thead><tbody>{rows.map(f=><tr key={f.id}><td data-label="الأسرة"><button className="link" type="button" onClick={()=>onOpen(f.id)}><NameText>{f.parent_name??'أسرة بدون اسم'}</NameText></button>{f.matched_child&&<p className="hint">الطفل: <NameText>{f.matched_child}</NameText>{phones&&f.primary_phone?' · آخر 4 أرقام: '+f.primary_phone.replace(/[^0-9]/g,'').slice(-4):''}</p>}</td>{phones&&<td data-label="رقم التواصل" dir="ltr">{f.primary_phone??'مش محدد'}</td>}<td data-label="المرحلة">{labelFor(labels.stages,f.stage_key)}</td><td data-label="الأولوية">{(f.priority&&PRIORITY_LABELS[f.priority])||'مش محددة'}</td>{phones&&<td data-label="الخطوة التالية">{nextStepLabel(f.next_step)||'مش محدد'}</td>}<td data-label="المتابعة (القاهرة)">{formatInstantShort(f.next_step_at,undefined,'مفيش متابعة')}</td><td data-label="الحالة">{!f.contact_opt_out&&!f.out_of_market?'بدون علامات':<>{f.contact_opt_out&&<StatusBadge>عدم التواصل</StatusBadge>} {f.out_of_market&&<StatusBadge>خارج السوق</StatusBadge>}</>}</td></tr>)}</tbody></DataTable></div>}{resource.data.total!==undefined&&<p className="hint" role="status">الإجمالي بالفلتر الحالي: {new Intl.NumberFormat('ar-EG-u-nu-latn').format(resource.data.total)} أسرة.</p>}</>;
    })()}</>;
}
function LostFamilies({me,labels,onOpen}:{me:Me;labels:FamilyLabels;onOpen:(id:string)=>void}){
  const {resource,reload}=useResource(readFamilies(me)?'lost-families':null,s=>lostFamilies(me,s)),phones=seePhones(me);
  return <><p className="hint">القائمة من النظام: موعد متابعة فات أو مسؤول مش نشط. بتظهر لحد 200 أسرة، ومش بتعني مرحلة الخسارة.</p><button className="link" type="button" onClick={reload}>تحديث المتابعات</button>{resource.status==='loading'&&<LoadingState/>}{resource.status==='error'&&<ErrorState message={resource.message} retry={reload}/>} {resource.status==='ready'&&(resource.data.length===0?<EmptyState message="مفيش متابعات متأخرة."/>:<DataTable label="عملاء يحتاجون متابعة"><thead><tr><th>الأسرة</th><th>المرحلة</th><th>المصدر</th><th>السبب</th>{phones&&<th>الخطوة التالية</th>}<th>الموعد (القاهرة)</th></tr></thead><tbody>{resource.data.map(f=><tr key={f.id}><td><button type="button" className="link" onClick={()=>onOpen(f.id)}><NameText>{f.parent_name??'أسرة بدون اسم'}</NameText></button></td><td>{labelFor(labels.stages,f.stage_key)}</td><td>{labelFor(labels.sources,f.source_key)}</td><td>{f.lost_reason==='assignee_inactive'?'المسؤول مش نشط':f.lost_reason==='next_step_overdue'?'موعد متابعة فات':'سبب مش متاح'}</td>{phones&&<td>{nextStepLabel(f.next_step)||'مش محدد'}</td>}<td>{formatInstant(f.next_step_at,undefined,'مفيش متابعة')}</td></tr>)}</tbody></DataTable>)}</>;
}
function CreateFamily({me,labels,onOpen,onBack}:{me:Me;labels:FamilyLabels;onOpen:(id:string)=>void;onBack:()=>void}){
  const mutation=useMutation(),[duplicate,setDuplicate]=useState<{id:string|null}|null>(null);
  async function save(body:Record<string,unknown>){
    if(!writeFamilies(me)||!seePhones(me)||mutation.uncertain)return;
    setDuplicate(null);
    const result=await mutation.run(async signal=>{
      const contacts=body.contacts as {phone:string}[];
      for(const contact of contacts){const found=await lookupPhone(me,contact.phone,signal);if(found.exists)return {kind:'duplicate' as const,id:found.family_id};}
      const card=await createFamily(me,body,signal);return {kind:'created' as const,id:card.family.id};
    });
    if(result.status==='success'){if(result.data.kind==='created')onOpen(result.data.id);else setDuplicate({id:result.data.id});}
  }
  return <>{mutation.message&&<ErrorState message={mutation.message}/>}
    {duplicate&&<div className="screen-error" role="alert">الرقم مرتبط بأسرة بالفعل. {duplicate.id&&<button type="button" className="link" onClick={()=>onOpen(duplicate.id!)}>فتح الأسرة الموجودة</button>}</div>}
    {mutation.uncertain&&<p className="hint">ارجع لقائمة الأسر وراجع إذا كان بطاقة الأسرة اتعمل قبل أي محاولة جديدة.</p>}
    <FamilyForm me={me} labels={labels} busy={mutation.pending||mutation.uncertain} onSave={body=>void save(body)} onCancel={onBack}/>
    {mutation.uncertain&&<button type="button" onClick={onBack}>رجوع للمراجعة</button>}
  </>;
}
export function Families({me,initialId,onOpenInvoice}:{me:Me;initialId?:string;onOpenInvoice?:(invoiceId:string)=>void}){
  const [view,setView]=useState<{kind:'list'|'create'|'lost'}|{kind:'detail';id:string}>(initialId?{kind:'detail',id:initialId}:{kind:'list'});
  const labels=useResource(readFamilies(me)?'families-labels':null,familyLabels,LABELS_STALE_MS);
  const allowed=writeFamilies(me)&&seePhones(me);
  const open=(id:string)=>setView({kind:'detail',id}),back=()=>setView({kind:'list'});
  return <section><PageHeader title="الأسر"><p className="hint">إدارة بيانات العملاء والمتابعة. المرحلة هنا محفوظة مؤقتًا وقد تتأخر دقايق؛ المرحلة الفعلية في لوحة المبيعات.</p></PageHeader>
    {(view.kind==='list'||view.kind==='lost')&&readFamilies(me)&&<div className="screen-actions"><button type="button" className="link" aria-pressed={view.kind==='list'} onClick={back}>كل الأسر</button><button type="button" className="link" aria-pressed={view.kind==='lost'} onClick={()=>setView({kind:'lost'})}>عملاء يحتاجون متابعة</button></div>}
    {labels.resource.status==='idle'&&<EmptyState message="الصفحة مش متاحة لحسابك."/>}{labels.resource.status==='loading'&&<LoadingState/>}{labels.resource.status==='error'&&<ErrorState message={labels.resource.message} retry={labels.reload}/>}
    {labels.resource.status==='ready'&&(view.kind==='detail'?<FamilyDetail key={view.id} me={me} id={view.id} labels={labels.resource.data} onBack={back} onOpenInvoice={onOpenInvoice}/>:view.kind==='create'&&allowed?<CreateFamily me={me} labels={labels.resource.data} onOpen={open} onBack={back}/>:view.kind==='lost'?<LostFamilies me={me} labels={labels.resource.data} onOpen={open}/>:<FamilyList me={me} labels={labels.resource.data} onOpen={open} onCreate={()=>setView({kind:'create'})} onImport={()=>window.location.assign('#/imports')}/>)}
  </section>;
}
