import './billing.css';
import { useRef,useState,type FormEvent,type ReactNode } from 'react';
import { useFinanceHeadingFocus } from './useFinanceHeadingFocus';

import type { Me } from '../../../web/api';
import { accessKey } from '../../../web/access';
import { PageHeader,LoadingState,EmptyState,ErrorState,StatusBadge } from '../../../web/components';
import { useResource,type Resource } from '../../../web/useResource';
import { useMutation } from '../../../web/useMutation';
import { cairoToday } from '../../../shared/time';
import { CURRENCIES } from '../../../contracts/types';
import { listTeachers,type Teacher } from '../../teachers/ui/client';
import { Money,Pager } from './parts';
import { canReadPayroll,canManagePayroll,canReadOwnPayroll,listPayroll,listOwnPayroll,payrollDetail,payrollCategories,parsePayrollInput,validPayrollPeriod,PAYROLL_PERIOD_ERROR,draftAttempt,createPayrollDraft,revisePayrollDraft,confirmPayrollDraft,cancelPayrollDraft,cancelReasons,unavailable,NoLinkedTeacher,parsePaymentAmount,recordPayrollPaymentDraft,type PayrollFacts,type PayrollRow,type PayrollDetail,type PayrollDraftInput,type CancelReason } from './payroll-client';
import { formatDate } from '../../../web/format';
type Load<T>={kind:'data';data:T}|{kind:'unavailable'}|{kind:'not_teacher'};
function useLoad<T>(key:string|null,load:(signal:AbortSignal)=>Promise<T>){
  return useResource<Load<T>>(key,async s=>{try{return {kind:'data',data:await load(s)};}catch(e){if(e instanceof NoLinkedTeacher)return {kind:'not_teacher'};if(unavailable(e))return {kind:'unavailable'};throw e;}});
}
function data<T>(r:Resource<Load<T>>):T|undefined{return r.status==='ready'&&r.data.kind==='data'?r.data.data:undefined;}
function Unavailable({retry,children}:{retry?:()=>void;children?:ReactNode}){return <div className="payroll-unavailable" role="alert"><strong>مش متاح حاليًا</strong><p>{children??'معرفتش أوصل لبيانات المرتبات. اتأكد من الصلاحيات أو إن الربط مكتمل أو الاتصال شغال.'}</p>{retry&&<button type="button" className="billing-secondary" onClick={retry}>تحديث البيانات</button>}</div>;}
function Result<T>({resource,reload,children}:{resource:Resource<Load<T>>;reload:()=>void;children:(v:T)=>ReactNode}){
  if(resource.status==='error')return <ErrorState message={resource.message} retry={reload}/>;
  if(resource.status!=='ready')return <LoadingState/>;
  if(resource.data.kind==='not_teacher')return <Unavailable retry={reload}>مفيش ملف مدرس نشط مرتبط بحسابك.</Unavailable>;
  return resource.data.kind==='unavailable'?<Unavailable retry={reload}/>:<>{children(resource.data.data)}</>;
}
const statusLabel={draft:'مسودة',confirmed:'معتمد',cancelled:'ملغي',voided:'معكوس'};
const teacherName=(teachers:readonly Teacher[]|undefined,id:string)=>teachers?.find(t=>t.id===id)?.name.trim()||'مش متاح';
function Period({start,end}:{start:string;end:string}){return <bdi>{formatDate(start)} — {formatDate(end)}</bdi>;}
function Facts({row,name,category}:{row:PayrollFacts;name:string;category:string}){return <dl className="payroll-facts"><div><dt>المدرس</dt><dd>{name}</dd></div><div><dt>التصنيف</dt><dd>{category}</dd></div><div><dt>فترة الاستحقاق</dt><dd><Period start={row.period_start} end={row.period_end}/></dd></div><div><dt>قيمة الاستحقاق</dt><dd><Money amount={row.amount} currency={row.currency}/></dd></div></dl>;}
function Balances({row}:{row:PayrollRow}){return <dl className="payroll-facts"><div><dt>المصروف</dt><dd><Money amount={row.paid_amount} currency={row.currency}/></dd></div><div><dt>المتبقي للصرف</dt><dd>{row.status==='confirmed'?<Money amount={row.outstanding} currency={row.currency}/>:'مش مستحق للصرف'}</dd></div></dl>;}
function Row({row,name,own,onOpen}:{row:PayrollRow;name:string;own:boolean;onOpen?:()=>void}){return <article className="billing-row-card payroll-card" role={onOpen||own?'listitem':undefined}><header className="payroll-card-heading"><strong>{own?'استحقاق مرتب':name}</strong><StatusBadge>{statusLabel[row.status]}</StatusBadge></header><Facts row={row} name={name} category={row.category_label??'مش متاح'}/><Balances row={row}/>{onOpen&&<footer><button type="button" className="billing-secondary" aria-label={'فتح التفاصيل: '+name+' — '+row.period_start+' إلى '+row.period_end} onClick={onOpen}>فتح التفاصيل</button></footer>}</article>;}
export function Payroll({me,mode='manage'}:{me:Me;mode?:'manage'|'read'|'own'}){
  if(mode==='own'?!canReadOwnPayroll(me):mode==='manage'?!canManagePayroll(me):!canReadPayroll(me))return <Unavailable>الصفحة غير متاحة لحسابك.</Unavailable>;
  return <Screen key={me.user.id+accessKey(me)+mode} me={me} mode={mode}/>;
}
function Screen({me,mode}:{me:Me;mode:'manage'|'read'|'own'}){
  const own=mode==='own',manage=mode==='manage',[cursors,setCursors]=useState<string[]>([]),[selected,setSelected]=useState<string|null>(null),[editing,setEditing]=useState<PayrollRow|null|undefined>(undefined),[revision,setRevision]=useState(0);
  const teachers=useLoad(!own?'payroll-teachers':null,s=>listTeachers(me,'',s));
  const listing=useLoad(editing===undefined&&!selected?JSON.stringify([mode,cursors,revision]):null,s=>own?listOwnPayroll(me,s,cursors.at(-1)):listPayroll(me,s,cursors.at(-1)));
  const names=data(teachers.resource),heading=useFinanceHeadingFocus(editing!==undefined?'editor':selected?'detail':'list');
  function saved(id:string){setEditing(undefined);setSelected(id);setRevision(n=>n+1);}
  function back(){setSelected(null);setEditing(undefined);setRevision(n=>n+1);}
  return <section className="billing-screen payroll-screen" dir="rtl"><PageHeader title={own?'مرتباتي':'مرتبات المدرسين'} action={manage&&!selected&&editing===undefined&&data(listing.resource)?<button type="button" className="primary-action" onClick={()=>setEditing(null)}>+ إضافة استحقاق</button>:undefined}><p className="billing-intro">{own?'عرض استحقاقاتك المسجلة فقط.':'تسجيل الاستحقاقات يدويًا من غير حساب تلقائي أو صرف.'}</p></PageHeader>
    {editing!==undefined?<Editor key={editing?.payroll_id??'new'} me={me} original={editing} teachers={teachers} onSaved={saved} onBack={()=>{setEditing(undefined);if(editing===null)back();}}/>:selected?<Detail key={selected} me={me} id={selected} manage={manage} name={id=>teacherName(names,id)} onEdit={setEditing} onBack={back}/>:<section className="billing-panel"><header className="billing-list-heading"><div><h3 ref={heading} tabIndex={-1}>{own?'استحقاقاتي':'سجل الاستحقاقات'}</h3><p className="hint">كل مبلغ بعملته الأصلية. اعتماد الاستحقاق لا يعني صرفه.</p></div><button type="button" className="billing-secondary" onClick={()=>{listing.reload();if(!own)teachers.reload();}}>تحديث</button></header><Result resource={listing.resource} reload={listing.reload}>{p=><>{p.rows.length?<div className="payroll-grid" role="list" aria-label="استحقاقات المرتبات">{p.rows.map(r=><Row key={r.payroll_id} row={r} name={own?p.teacher_name??'مش متاح':teacherName(names,r.teacher_id)} own={own} onOpen={own?undefined:()=>setSelected(r.payroll_id)}/>)}</div>:<EmptyState message="مفيش استحقاقات مسجلة في هذه الصفحة."/>}<Pager count={cursors.length} next={p.next_cursor} onBack={()=>setCursors(c=>c.slice(0,-1))} onNext={c=>setCursors(old=>[...old,c])}/></>}</Result></section>}
  </section>;
}
function initial(r:PayrollRow|null):PayrollDraftInput{const today=cairoToday(new Date());return r?{teacher_id:r.teacher_id,category_code:r.category_code,period_start:r.period_start,period_end:r.period_end,amount:String(BigInt(r.amount)/100n)+'.'+String(BigInt(r.amount)%100n).padStart(2,'0'),currency:r.currency}:{teacher_id:'',category_code:'',period_start:today.slice(0,7)+'-01',period_end:today,amount:'',currency:''};}
function Editor({me,original,teachers,onSaved,onBack}:{me:Me;original:PayrollRow|null;teachers:ReturnType<typeof useLoad<Teacher[]>>;onSaved:(id:string)=>void;onBack:()=>void}){
  const [form,setForm]=useState(()=>initial(original)),[review,setReview]=useState<PayrollFacts|null>(null),[error,setError]=useState(''),[missing,setMissing]=useState(false);
  const attempt=useRef<{payroll:PayrollFacts;idempotency_key:string}|null>(null),mutation=useMutation(),categories=useLoad('payroll-categories',s=>payrollCategories(me,s)),ts=data(teachers.resource),cs=data(categories.resource),busy=mutation.pending||mutation.uncertain;
  const heading=useFinanceHeadingFocus(review?'review':'editor',true);
  const patch=(k:keyof PayrollDraftInput,v:string)=>{setForm(f=>({...f,[k]:v}));setError('');};
  function prepare(e:FormEvent){e.preventDefault();if(busy||review||missing)return;
    // B8-18: الفترة ليها سطرها المستقل وبيتقال قبل باقي الشروط.
    if(!validPayrollPeriod(form.period_start,form.period_end)){setError(PAYROLL_PERIOD_ERROR);return;}
    // وبعدها أول خانة ناقصة بس، بالترتيب، مع الانتقال ليها.
    const first=!form.teacher_id?'المدرس':!form.category_code?'التصنيف':!form.amount.trim()?'المبلغ':!form.currency?'العملة':null;
    if(first){setError('ناقص: '+first+'. اكتبه عشان تراجع المسودة.');document.getElementById({المدرس:'payroll-teacher',التصنيف:'payroll-category',المبلغ:'payroll-amount',العملة:'payroll-currency'}[first])?.focus();return;}
    const f=parsePayrollInput(form);if(!f||!ts?.some(t=>t.id===f.teacher_id)||!cs?.some(c=>c.code===f.category_code)){setError('راجع المدرس والتصنيف والمبلغ والعملة والفترة. مينفعش تسجل تاريخ في المستقبل.');return;}setError('');setReview(f);}
  async function send(){if(!review||mutation.pending||missing)return;
    let request:ReturnType<typeof draftAttempt>|null=null;
    if(!original){try{request=draftAttempt(review,attempt.current);attempt.current=request;}catch{setError('معرفتش أعمل معرّف آمن للعملية.');return;}}
    if(mutation.uncertain)mutation.resetAfterReview();
    const result=await mutation.run(s=>original?revisePayrollDraft(me,original,review,s):createPayrollDraft(me,request!,s));
    if(result.status==='success'){onSaved(result.data.payroll_id);return;}
    if(result.status==='error'){if(result.code==='forbidden'||result.code==='not_found')setMissing(true);else setError(result.message);}
    if(result.status==='uncertain')setError('نتيجة الحفظ مش مؤكدة بسبب الاتصال أو الرد. راجع نفس البيانات وجرّب تاني بنفس الطلب من غير تغيير.');
  }
  const today=cairoToday(new Date()),teacher=review?teacherName(ts,review.teacher_id):'',category=review?cs?.find(c=>c.code===review.category_code)?.label??'مش متاح':'';
  return <section className="billing-panel payroll-editor" aria-busy={mutation.pending}><h3 ref={!review?heading:undefined} tabIndex={-1}>{original?'تعديل المسودة':'استحقاق جديد'}</h3><p className="hint">إدخال يدوي، وتاريخ الترحيل الطبيعي هو نهاية الفترة بتوقيت القاهرة. لازم نهاية الفترة تكون بعد البداية.</p>
    {missing?<Unavailable>الحفظ مش متاح. ارجع للسجل وحدّث البيانات.</Unavailable>:null}{error&&<ErrorState message={error}/>}
    {review?<div className="payroll-review"><h4 ref={heading} tabIndex={-1}>مراجعة المسودة قبل الحفظ</h4><Facts row={review} name={teacher} category={category}/><p className="hint">حفظ المسودة مبيعملش قيد محاسبي. الاعتماد خطوة مستقلة.</p>{mutation.uncertain&&<Unavailable>نتيجة المحاولة السابقة مش مؤكدة. أعد نفس الطلب بس.</Unavailable>}<div className="screen-actions"><button type="button" className="primary-action" disabled={mutation.pending||missing} onClick={()=>void send()}>{mutation.uncertain?'إعادة نفس الطلب':'حفظ المسودة'}</button><button type="button" className="billing-secondary" disabled={busy} onClick={()=>{setReview(null);setMissing(false);setError('');}}>رجوع للتعديل</button></div></div>:<><Result resource={teachers.resource} reload={teachers.reload}>{v=>!v.length?<EmptyState message="مفيش مدرس متاح للاختيار."/>:null}</Result><Result resource={categories.resource} reload={categories.reload}>{v=>!v.length?<EmptyState message="مفيش تصنيف مصروف نشط."/>:null}</Result><form className="payroll-form" onSubmit={prepare} noValidate><fieldset disabled={busy||missing||!ts?.length||!cs?.length}><div className="payroll-fields"><label>المدرس<select id="payroll-teacher" required value={form.teacher_id} onChange={e=>patch('teacher_id',e.target.value)}><option value="">اختيار المدرس</option>{ts?.map(t=><option key={t.id} value={t.id}>{t.name}{t.active?'':' (مش نشط)'}</option>)}</select></label><label>تصنيف المصروف<select id="payroll-category" required value={form.category_code} onChange={e=>patch('category_code',e.target.value)}><option value="">اختيار التصنيف</option>{cs?.map(c=><option key={c.code} value={c.code}>{c.number?c.number+' '+c.label:c.label}</option>)}</select></label><label>بداية الفترة<input required type="date" dir="ltr" max={today} value={form.period_start} onChange={e=>patch('period_start',e.target.value)}/></label><label>نهاية الفترة / تاريخ الترحيل<input required type="date" dir="ltr" max={today} value={form.period_end} onChange={e=>patch('period_end',e.target.value)}/></label><label>المبلغ<input required type="text" inputMode="decimal" dir="ltr" id="payroll-amount" value={form.amount} onChange={e=>patch('amount',e.target.value)} placeholder="0.00"/></label><label>العملة<select id="payroll-currency" required value={form.currency} onChange={e=>patch('currency',e.target.value)}><option value="">اختيار العملة</option>{CURRENCIES.map(c=><option key={c}>{c}</option>)}</select></label></div><button type="submit" className="primary-action">مراجعة المسودة</button></fieldset></form></>}
    <button type="button" className="billing-secondary" disabled={busy} onClick={onBack}>العودة</button></section>;
}
function Block({detail}:{detail:PayrollDetail}){const b=detail.confirmation_block;return b?<div className="screen-error" role="alert">{b.kind==='closed_period'?<p>الفترة المحاسبية مقفولة. مينفعش تعتمد الاستحقاق دلوقتي. الترحيل المؤجل مش متاح في الشاشة دي.</p>:<p>الفترة متداخلة مع استحقاق معتمد لنفس المدرس: <Period start={b.period_start} end={b.period_end}/>. راجع الفترة قبل الاعتماد.</p>}</div>:null;}
function Detail({me,id,manage,name,onEdit,onBack}:{me:Me;id:string;manage:boolean;name:(id:string)=>string;onEdit:(r:PayrollRow)=>void;onBack:()=>void}){
  const resource=useLoad(id,s=>payrollDetail(me,id,s)),mutation=useMutation(),[review,setReview]=useState<{detail:PayrollDetail;kind:'confirm'|'cancel';reason:CancelReason|''}|null>(null),[error,setError]=useState(''),[missing,setMissing]=useState(false);
  const busy=mutation.pending||mutation.uncertain,heading=useFinanceHeadingFocus(review?.kind??'detail',true);
  async function send(){if(!review||mutation.pending||missing||review.kind==='cancel'&&!review.reason)return;const a=review;if(mutation.uncertain)mutation.resetAfterReview();
    const result=await mutation.run(s=>a.kind==='confirm'?confirmPayrollDraft(me,a.detail,s):cancelPayrollDraft(me,a.detail.row,a.reason as CancelReason,s));
    if(result.status==='success'){setReview(null);setError('');resource.reload();return;}
    if(result.status==='error'){setReview(null);if(result.code==='forbidden'||result.code==='not_found')setMissing(true);else{setError(result.message);resource.reload();}}
    if(result.status==='uncertain')setError('نتيجة الإجراء مش مؤكدة. راجع نفس المبلغ والفترة وبعدها أعد نفس الطلب من غير تغيير.');
  }
  return <section className="billing-panel payroll-detail" aria-busy={mutation.pending}><header className="billing-list-heading"><h3 ref={!review?heading:undefined} tabIndex={-1}>تفاصيل الاستحقاق</h3><button type="button" className="billing-secondary" disabled={busy} onClick={onBack}>العودة للسجل</button></header>{error&&<ErrorState message={error}/>}
    {missing?<Unavailable retry={()=>{setMissing(false);resource.reload();}}/>:review?<div className="payroll-review"><h4 ref={heading} tabIndex={-1}>{review.kind==='confirm'?'تأكيد اعتماد الاستحقاق':'تأكيد إلغاء المسودة'}</h4><Facts row={review.detail.row} name={name(review.detail.row.teacher_id)} category={review.detail.row.category_label??'مش متاح'}/>
      {review.kind==='confirm'?<p>هيتسجل استحقاق مالي بنفس المبلغ والعملة في تاريخ نهاية الفترة، من غير صرف نقدي. الاستحقاق مينفعش يتعدل بعد الاعتماد.</p>:<label>سبب الإلغاء<select required value={review.reason} disabled={busy} onChange={e=>setReview(r=>r?{...r,reason:e.target.value as CancelReason|''}:r)}><option value="">اختيار السبب</option>{cancelReasons.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>}
      {mutation.uncertain&&<Unavailable>نتيجة الطلب السابق مش مؤكدة. أعد نفس الطلب بس.</Unavailable>}<div className="screen-actions"><button type="button" className="primary-action" disabled={mutation.pending||review.kind==='cancel'&&!review.reason} onClick={()=>void send()}>{mutation.uncertain?'إعادة نفس الطلب':review.kind==='confirm'?'اعتماد الاستحقاق':'إلغاء المسودة'}</button><button type="button" className="billing-secondary" disabled={busy} onClick={()=>setReview(null)}>رجوع</button></div></div>:<Result resource={resource.resource} reload={resource.reload}>{d=><><Row row={d.row} name={name(d.row.teacher_id)} own={false}/><p>تاريخ الترحيل: {d.row.posting_date?<bdi dir="ltr">{d.row.posting_date}</bdi>:'مش متاح'}</p><Block detail={d}/>{manage&&d.row.status==='draft'?<>{!validPayrollPeriod(d.row.period_start,d.row.period_end)&&<ErrorState message={PAYROLL_PERIOD_ERROR}/>}<div className="screen-actions"><button type="button" className="primary-action" disabled={!validPayrollPeriod(d.row.period_start,d.row.period_end)||d.confirmation_block!==null||d.row.period_end>cairoToday(new Date())} onClick={()=>setReview({detail:d,kind:'confirm',reason:''})}>مراجعة الاعتماد</button><button type="button" className="billing-secondary" onClick={()=>onEdit(d.row)}>تعديل المسودة</button><button type="button" className="billing-secondary" onClick={()=>setReview({detail:d,kind:'cancel',reason:''})}>إلغاء المسودة</button></div></>:manage&&d.row.status==='confirmed'&&(d.row.outstanding??0)>0?<PayForm me={me} row={d.row} onDone={resource.reload}/>:<p className="hint">السجل للقراءة فقط.</p>}</>}</Result>}
  </section>;
}
/** Slice D (Ahmed, 29 Nov 2026): the administration records each salary payment by hand. The system never transfers money. */
function PayForm({me,row,onDone}:{me:Me;row:PayrollRow;onDone:()=>void}){
  const today=cairoToday(new Date()),[amount,setAmount]=useState(''),[day,setDay]=useState(today),[error,setError]=useState(''),[ok,setOk]=useState(false),mutation=useMutation(),key=useRef<string|null>(null);
  const minor=parsePaymentAmount(amount),valid=minor!==null&&minor<=(row.outstanding??0)&&day<=today&&(!row.posting_date||day>=row.posting_date);
  async function submit(e:FormEvent){e.preventDefault();if(!valid||mutation.pending)return;setError('');setOk(false);
    if(!mutation.uncertain||!key.current)key.current=crypto.randomUUID();else mutation.resetAfterReview();
    const r=await mutation.run(s=>recordPayrollPaymentDraft(me,row,minor!,day,key.current!,s));
    if(r.status==='success'){key.current=null;setAmount('');setOk(true);onDone();return;}
    if(r.status==='error')setError(r.message);if(r.status==='uncertain')setError('نتيجة التسجيل مش مؤكدة. اضغط تاني بنفس البيانات من غير ما تغيرها.');
  }
  return <form className="billing-form payroll-pay" aria-label="تسجيل صرف المرتب" onSubmit={submit}><fieldset disabled={mutation.pending}><legend>تسجيل صرف</legend>
    <p className="hint">سجّل المبلغ اللي اتصرف فعلًا للمدرس. السيستم مبيحولش فلوس. المتبقي: <Money amount={row.outstanding} currency={row.currency}/></p>
    {error&&<ErrorState message={error}/>}{ok&&<p role="status">اتسجل الصرف.</p>}
    <div className="payroll-fields"><label>{`المبلغ (${row.currency})`}<input required inputMode="decimal" dir="ltr" value={amount} disabled={mutation.uncertain} onChange={e=>{setAmount(e.target.value);setOk(false);}} placeholder="0.00"/></label><label>تاريخ الصرف<input required type="date" dir="ltr" max={today} min={row.posting_date??undefined} value={day} disabled={mutation.uncertain} onChange={e=>setDay(e.target.value)}/></label></div>
    <button type="submit" className="primary-action" disabled={!valid}>{mutation.uncertain?'إعادة نفس الطلب':'تسجيل الصرف'}</button></fieldset></form>;
}
