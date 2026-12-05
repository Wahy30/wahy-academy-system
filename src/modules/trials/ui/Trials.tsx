// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { useState } from 'react';
import type { Me } from '../../../web/api';
import { permissionScope } from '../../../web/access';
import { LABELS_STALE_MS, useResource } from '../../../web/useResource';
import { useMutation } from '../../../web/useMutation';
import { NameText, DataTable, EmptyState, ErrorState, FilterBar, LoadingState, PageHeader, StatusBadge } from '../../../web/components';
import { labelFor } from '../../../web/labels';
import { useDirectory } from '../../../web/directory';
import { addDays, CAIRO_TZ, localDate } from '../../../shared/time';
import { getMyTeacher, listTeachers, readTeachers, type Teacher } from '../../teachers/ui/client';
import { bookingFamilies, bookingFamily, bookTrial, canAct, canBook, canReadTrialFamily, canRebook, changeTrial, getTrial, listTrials, readTrials, rebookTrial, trialLabels } from './client';
import { defaultList, isMinute, validList, type Action, type BookingFamily, type ListQuery, type Selection, type Trial } from './validation';
import { BookingForm } from './BookingForm';
import { GroupStatus, TrialDetail } from './TrialDetail';
import { TimeSide } from './TrialSlots';
type View={kind:'list'|'create'}|{kind:'detail'|'rebook';id:string};
export function Trials({me}:{me:Me}){
  const allowed=readTrials(me),ownScope=permissionScope(me,'trials.read')==='own',bookable=canBook(me);
  const [view,setView]=useState<View>({kind:'list'}),[query,setQuery]=useState(()=>defaultList()),[ack,setAck]=useState<Trial|null>(null),[notice,setNotice]=useState(''),[revision,setRevision]=useState(0),[refreshToken,setRefreshToken]=useState(0),[reviewing,setReviewing]=useState(false),[reviewQuery,setReviewQuery]=useState<ListQuery|null>(null);
  const mutation=useMutation(),busy=mutation.pending||mutation.uncertain;
  const ownRead=useResource(allowed&&ownScope?'trial-own-teacher':null,s=>getMyTeacher(me,s));
  const own=ownRead.resource.status==='ready'?ownRead.resource.data.teacher:null,scopeReady=allowed&&(!ownScope||!!own);
  const labels=useResource(allowed?'trial-labels':null,trialLabels,LABELS_STALE_MS),catalogs=labels.resource.status==='ready'?labels.resource.data:null;
  const teacherRead=useResource(scopeReady&&!ownScope&&readTeachers(me)?'trial-teachers':null,s=>listTeachers(me,'',s)),teachers=teacherRead.resource.status==='ready'?teacherRead.resource.data:own?[own]:[];
  const familyChoices=useResource(scopeReady&&bookable&&view.kind==='list'?'trial-family-filter':null,s=>bookingFamilies(me,undefined,s));
  const list=useResource(scopeReady&&validList(query)?'trial-list:'+JSON.stringify(query):null,s=>listTrials(me,query,own,s)),rows=list.resource.status==='ready'?list.resource.data:[];
  const names=useDirectory(me,rows.map(t=>t.family_id),false);
  const detailId=view.kind==='detail'||view.kind==='rebook'?view.id:null;
  const detail=useResource(scopeReady&&detailId?'trial:'+detailId:null,s=>getTrial(me,detailId!,own,s));
  const fetched=detail.resource.status==='ready'?detail.resource.data:null;
  const current=fetched&&ack&&ack.id===fetched.id&&ack.updated_at>=fetched.updated_at?ack:fetched;
  const familyRead=useResource(current&&canReadTrialFamily(me)?'trial-detail-family:'+current.family_id:null,s=>bookingFamily(me,current!.family_id,s)),family=familyRead.resource.status==='ready'?familyRead.resource.data:null;
  const reviewRead=useResource(scopeReady&&reviewing&&reviewQuery?'trial-review:'+JSON.stringify(reviewQuery):null,s=>listTrials(me,reviewQuery!,own,s));
  const reviewed=reviewing&&(reviewQuery?reviewRead.resource.status==='ready'&&(view.kind!=='rebook'||detail.resource.status==='ready'):detail.resource.status==='ready');
  function navigate(next:View){if(busy)return;setView(next);if(!('id' in next)||next.id!==detailId)setAck(null);setNotice('');setRevision(r=>r+1);setRefreshToken(0);}
  function changeFilter<K extends keyof ListQuery>(key:K,value:ListQuery[K]){if(busy)return;setQuery(q=>({...q,[key]:value}));}
  async function submit(operation:(signal:AbortSignal)=>Promise<Trial>,target:ListQuery|null){
    if(mutation.uncertain||mutation.pending)return;
    setReviewQuery(target);setReviewing(false);setNotice('');
    const result=await mutation.run(operation);
    if(result.status==='success'){
      setAck(result.data);setView({kind:'detail',id:result.data.id});setNotice('اتسجل الإجراء.');setRevision(r=>r+1);list.reload();familyRead.reload();
    }else if(result.status==='uncertain'){setRevision(r=>r+1);}
    else if(result.status==='error'){
      if(result.code==='conflict'){setRefreshToken(r=>r+1);list.reload();if(detailId){setAck(null);if(view.kind==='rebook')setView({kind:'detail',id:detailId});detail.reload();familyRead.reload();}}
      if(view.kind==='detail')setRevision(r=>r+1);
    }
  }
  function saveBooking(f:BookingFamily|null,childId:string,selection:Selection,teacher:Teacher){
    if(!isMinute(selection.starts_at))return;
    const day=localDate(new Date(selection.starts_at),CAIRO_TZ),target:ListQuery={...defaultList(),from:day,to:addDays(day,1),teacher_id:teacher.id,limit:200};
    if(view.kind==='create'&&bookable&&f)void submit(s=>bookTrial(me,f,childId,selection,teacher,s),target);
    else if(view.kind==='rebook'&&current&&canRebook(me,current,own,rows,family))void submit(s=>rebookTrial(me,current,own,rows,family,selection,teacher,s),target);
  }
  function action(a:Action){if(!current||!canAct(me,current,own,a.kind))return;void submit(s=>changeTrial(me,current,own,a,s),null);}
  function review(){if(!mutation.uncertain||mutation.pending)return;setReviewing(true);setAck(null);if(reviewQuery)reviewRead.reload();if(detailId)detail.reload();}
  function finishReview(){if(!reviewed||mutation.pending)return;mutation.resetAfterReview();setReviewing(false);setRevision(r=>r+1);if(reviewQuery){setView({kind:'list'});setQuery(reviewQuery);list.reload();}setReviewQuery(null);}
  if(!allowed)return <p role="alert">الصفحة مش متاحة لحسابك.</p>;
  return <section className="coordination-trials"><PageHeader title="التجارب" action={view.kind==='list'&&bookable?<button type="button" className="primary-action" disabled={busy} onClick={()=>navigate({kind:'create'})}>حجز تجربة</button>:undefined}/>
    {me.user.role==='sales'&&<p className="hint">التجارب الحالية بتظهر لكل الأسر. الحجز الجديد وتفاصيل الأسرة في نطاق الأسر المسندة لحسابك فقط. إعادة الحجز والإجراءات على التجارب الموجودة تفضل حسب صلاحياتك.</p>}
    {notice&&<p role="status">{notice}</p>}{mutation.message&&<ErrorState message={mutation.message}/>}
    {mutation.uncertain&&<section className="card"><h3>مراجعة نتيجة العملية</h3><p>راجع البيانات الحالية قبل أي محاولة تانية. متكررش إجراء ممكن يكون اتنفذ.</p><button type="button" className="primary-action" disabled={mutation.pending} onClick={review}>مراجعة البيانات من السيستم</button>
      {reviewing&&reviewQuery&&reviewRead.resource.status==='loading'&&<LoadingState/>}{reviewing&&reviewQuery&&reviewRead.resource.status==='error'&&<ErrorState message={reviewRead.resource.message} retry={review}/>}
      {reviewing&&reviewQuery&&reviewRead.resource.status==='ready'&&<><p className="hint">نتائج يوم الحجز والمدرس المطلوبين. الحد 200. عدم ظهور تجربة مش دليل إن الحجز فشل.</p><DataTable label="مراجعة الحجوزات"><thead><tr><th>التجربة (القاهرة)</th><th>الطفل</th><th>الحالة</th></tr></thead><tbody>{reviewRead.resource.data.map(t=><tr key={t.id}><td><TimeSide side={t.cairo}/></td><td><NameText>{t.child_name??'مش متاح'}</NameText></td><td>{catalogs?labelFor(catalogs.trial_statuses,t.status):'مش متاح'}</td></tr>)}</tbody></DataTable></>}
      {reviewed&&<button type="button" className="link" onClick={finishReview}>راجعت البيانات، السماح بالتعديل</button>}</section>}
    {view.kind!=='list'&&<button type="button" className="link" disabled={busy} onClick={()=>navigate({kind:'list'})}>رجوع للتجارب</button>}
    {ownRead.resource.status==='loading'&&<LoadingState/>}{ownRead.resource.status==='error'&&<ErrorState message={ownRead.resource.message} retry={ownRead.reload}/>}
    {labels.resource.status==='loading'&&<LoadingState/>}{labels.resource.status==='error'&&<ErrorState message={labels.resource.message} retry={labels.reload}/>}
    {teacherRead.resource.status==='error'&&<ErrorState message={teacherRead.resource.message} retry={teacherRead.reload}/>}
    {scopeReady&&view.kind==='list'&&catalogs&&<><p className="hint">الفترة الافتراضية اليوم إلى +7 أيام بتوقيت القاهرة. تاريخ النهاية مش شامل. حد القائمة {query.limit} تجربة.</p>
      <FilterBar><label>من (القاهرة)<input type="date" value={query.from} disabled={busy} onChange={e=>changeFilter('from',e.target.value)}/></label><label>إلى قبل (القاهرة)<input type="date" value={query.to} disabled={busy} onChange={e=>changeFilter('to',e.target.value)}/></label>
      <label>الحالة<select value={query.status} disabled={busy} onChange={e=>changeFilter('status',e.target.value)}><option value="">كل الحالات</option>{catalogs.trial_statuses.map(l=><option value={l.key} key={l.key}>{l.label}</option>)}</select></label>
      {!ownScope&&readTeachers(me)&&<label>المدرس<select value={query.teacher_id} disabled={busy} onChange={e=>changeFilter('teacher_id',e.target.value)}><option value="">كل المدرسين</option>{teachers.map(t=><option dir="auto" value={t.id} key={t.id}>{t.name}</option>)}</select></label>}
      {familyChoices.resource.status==='ready'&&<label>الأسرة (الأسر المتاحة في الصفحة الأولى)<select value={query.family_id} disabled={busy} onChange={e=>changeFilter('family_id',e.target.value)}><option value="">كل الأسر</option>{familyChoices.resource.data.families.map(f=><option dir="auto" value={f.id} key={f.id}>{f.parent_name??'بدون اسم'}</option>)}</select></label>}
      <label className="trial-check"><input type="checkbox" disabled={busy} checked={query.waiting_group_link==='true'} onChange={e=>changeFilter('waiting_group_link',e.target.checked?'true':'')}/>مستني جروب واتساب التجربة</label><button type="button" className="link" disabled={busy} onClick={list.reload}>تحديث التجارب</button></FilterBar>
      {!validList(query)&&<ErrorState message="راجع فلاتر البحث والتواريخ."/>}{list.resource.status==='loading'&&<LoadingState/>}{list.resource.status==='error'&&<ErrorState message={list.resource.message} retry={list.reload}/>}
      {list.resource.status==='ready'&&<>{rows.length>=query.limit&&<p className="hint">النتائج محدودة. ضيّق فترة البحث أو الفلاتر لعرض باقي التجارب.</p>}{!rows.length?<EmptyState/>:<DataTable label="قائمة التجارب" mobileCards><thead><tr><th>الطفل / الأسرة</th><th>المدرس</th><th>القاهرة</th><th>توقيت الأسرة</th><th>الحالة وجروب الواتساب</th><th>التقرير</th><th>التجربة</th></tr></thead><tbody>{rows.map(t=><tr key={t.id}><td data-label="الطفل / الأسرة">{names.child(t.family_id,t.child_id)?<><span className="cell-main"><bdi>{names.child(t.family_id,t.child_id)}</bdi></span>{names.family(t.family_id)?.parent_name&&<span className="cell-sub">أسرة <bdi>{names.family(t.family_id)!.parent_name}</bdi></span>}</>:<span data-id={t.family_id+' / '+t.child_id}>مش متاح</span>}</td><td data-label="المدرس"><NameText>{teachers.find(x=>x.id===t.teacher_id)?.name??('…'+t.teacher_id.slice(-6))}</NameText></td><td data-label="القاهرة"><TimeSide side={t.cairo}/></td><td data-label="توقيت الأسرة"><TimeSide side={t.client}/></td><td data-label="الحالة وجروب الواتساب"><StatusBadge>{labelFor(catalogs.trial_statuses,t.status)}</StatusBadge><GroupStatus trial={t}/></td><td data-label="التقرير">{t.report?'مسجل':'لسه مفيش تقرير'}</td><td data-label="التجربة"><button className="link" type="button" data-id={t.id} aria-label={"فتح التجربة: "+(names.child(t.family_id,t.child_id)??"طفل بدون اسم")} disabled={busy} onClick={()=>navigate({kind:'detail',id:t.id})}>فتح التجربة</button></td></tr>)}</tbody></DataTable>}</>}
    </>}
    {scopeReady&&view.kind==='create'&&bookable&&<BookingForm key={'create:'+revision} me={me} teachers={teachers} knownFamily={null} busy={busy} refreshToken={refreshToken} onSave={saveBooking} onCancel={()=>navigate({kind:'list'})}/>}
    {scopeReady&&detailId&&<>{detail.resource.status==='loading'&&<LoadingState/>}{detail.resource.status==='error'&&<ErrorState message={detail.resource.message} retry={mutation.uncertain?review:detail.reload}/>}
      {current&&catalogs&&view.kind==='detail'&&<><button type="button" className="link" disabled={busy} onClick={()=>{setAck(null);detail.reload();familyRead.reload();}}>تحديث التجربة</button><TrialDetail key={current.id+':'+revision} me={me} trial={current} own={own} known={rows} family={family} teachers={teachers} labels={catalogs} busy={busy} onAction={action} onRebook={()=>{if(canRebook(me,current,own,rows,family))navigate({kind:'rebook',id:current.id});}}/></>}
      {current&&view.kind==='rebook'&&canRebook(me,current,own,rows,family)&&<BookingForm key={current.id+':'+revision} me={me} teachers={teachers} old={current} knownFamily={family} busy={busy} refreshToken={refreshToken} onSave={saveBooking} onCancel={()=>navigate({kind:'detail',id:current.id})}/>}
      {current&&view.kind==='rebook'&&!canRebook(me,current,own,rows,family)&&<ErrorState message="إعادة الحجز مش متاحة للحالة الحالية."/>}
    </>}
  </section>;
}
