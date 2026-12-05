// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
import { useEffect, useRef, useState } from 'react';
import { api, errorText, HttpError, type Role } from '../../../web/api';
import { ltrIsolate } from '../../../web/components';
import { ARCHIVE_BYTES } from '../old-chat-upload-format';
import { ArchiveError, OLD_CHAT_ROOT, parseArchive, uploadArchive, type Archive, type ClassifierSettings, type Progress, type Provider, type Review } from './old-chat-client';
import './old-chat.css';
const categories:Record<string,string>={schedule_interest:'مهتم بالمواعيد',price_question:'استفسار عن السعر',no_reply:'مفيش رد واضح',opt_out:'رفض التواصل'};
const priority:Record<string,string>={hot:'عالية',warm:'متوسطة',cold:'منخفضة'};
const states:Record<string,string>={pending:'في انتظار التصنيف',classified:'اتصنفت',converted:'مرتبط ببطاقة أسرة',failed:'التصنيف فشل',erased:'اتخفت الهوية'};
const reasons:Record<string,string>={importer_inactive:'حساب المستورد مش نشط',invalid_fixture:'بيانات مش صالحة',job_failed:'التصنيف فشل',family_erased:'اتخفت هوية الأسرة',contact_removed:'اتحذفت جهة الاتصال'};
const modes:Record<Provider,string>={off:'مش نشط',fake:'تصنيف تجريبي',workers_ai:'Workers AI'};
interface Staff {id:string;name:string;role:Role;active:boolean}
export function OldChats({onOpenFamily}:{onOpenFamily?:(id:string)=>void}){
  const [config,setConfig]=useState<ClassifierSettings|null>(null),[provider,setProvider]=useState<Provider>('off'),[limit,setLimit]=useState(9000),[staff,setStaff]=useState<Staff[]>([]);
  const [source,setSource]=useState(''),[archive,setArchive]=useState<Archive|null>(null),[assignee,setAssignee]=useState(''),[approved,setApproved]=useState(false),[sent,setSent]=useState(0);
  const [progress,setProgress]=useState<Progress|null>(null),[review,setReview]=useState<Review|null>(null),[tab,setTab]=useState<'import'|'review'>('import'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const active=useRef<AbortController|null>(null);
  const clear=()=>{setSource('');setArchive(null);setApproved(false);};
  const showError=(e:unknown)=>{setError(e instanceof ArchiveError?(e.row?'بيانات مش صالحة في السطر '+e.row+'. ما اتقصش أي نص.':'ملف فارغ أو أكبر من الحد المسموح.'):errorText(e));if(e instanceof HttpError&&[401,403].includes(e.status)){clear();setReview(null);setProgress(null);}};
  async function operation(fn:(signal:AbortSignal)=>Promise<void>){
    if(active.current)return;
    const ctrl=new AbortController();active.current=ctrl;setBusy(true);setError('');setMessage('');
    try{await fn(ctrl.signal);}catch(e){if(!ctrl.signal.aborted)showError(e);}finally{if(active.current===ctrl){active.current=null;setBusy(false);}}
  }
  async function refresh(signal:AbortSignal,after?:string,loadReview=true){
    const p=await api<Progress>('GET',OLD_CHAT_ROOT,undefined,signal);if(signal.aborted)return;
    setProgress(p);if(p.assignee_id)setAssignee(p.assignee_id);
    if(loadReview){const r=await api<Review>('GET',OLD_CHAT_ROOT+'/review'+(after?'?after='+encodeURIComponent(after):''),undefined,signal);if(!signal.aborted)setReview(r);}
  }
  async function initialize(signal:AbortSignal){
    const c=await api<ClassifierSettings>('GET','/settings/old-chats',undefined,signal);if(signal.aborted)return;
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    // A malformed settings body (wrong endpoint shape) shows an error instead of crashing the screen.
    if(!c||typeof c.provider!=='string'||!Array.isArray(c.available_providers)||typeof c.daily_neurons!=='number')throw new HttpError(500,'invalid old chats settings');
    setConfig(c);setProvider(c.provider);setLimit(c.daily_neurons);
    if(c.upload_enabled){const users=await api<{users:Staff[]}>('GET','/users?limit=200',undefined,signal);if(signal.aborted)return;setStaff(users.users.filter(u=>u.active&&u.role!=='teacher'));await refresh(signal);}
  }
  useEffect(()=>{void operation(initialize);return()=>{active.current?.abort();active.current=null;};},[]);
  useEffect(()=>{if(!config?.upload_enabled||busy||!progress?.pending)return;const ctrl=new AbortController();const timer=window.setInterval(()=>{if(!active.current)void api<Progress>('GET',OLD_CHAT_ROOT,undefined,ctrl.signal).then(p=>{if(!ctrl.signal.aborted&&!active.current)setProgress(p);},()=>{});},10000);return()=>{ctrl.abort();window.clearInterval(timer);};},[config?.upload_enabled,busy,progress?.pending]);
  const prepare=(input:string)=>void operation(async signal=>{setArchive(null);setApproved(false);const value=await parseArchive(input);if(!signal.aborted){setArchive(value);setSource('');setSent(0);}});
  const upload=()=>void operation(async signal=>{if(!archive||!approved||!assignee)return;await uploadArchive(archive,assignee,signal,setSent);if(!signal.aborted){clear();setMessage('الدفعات اترفعت. التصنيف بيكمل في الخلفية.');await refresh(signal);}});
  const stop=()=>{active.current?.abort();active.current=null;setBusy(false);clear();setMessage('اتوقف الرفع. الدفعات المؤكدة محفوظة. اختار نفس الملف للاستكمال.');};
  const saveSettings=()=>void operation(async signal=>{const c=await api<ClassifierSettings>('PATCH','/settings/old-chats',{provider,daily_neurons:limit},signal);if(!signal.aborted){setConfig(c);setProvider(c.provider);setLimit(c.daily_neurons);setMessage('اتحفظت الإعدادات.');}});
  const convert=(id:string)=>void operation(async signal=>{await api('POST',OLD_CHAT_ROOT+'/'+encodeURIComponent(id)+'/convert',{},signal);if(!signal.aborted){setMessage('اتعملت بطاقة أسرة أو اتربطت ببطاقة موجودة.');await refresh(signal);}});
  const staged=progress?.uploaded??0;
  return <section className="old-chat-screen" dir="rtl" aria-label="المحادثات القديمة"><header><h2>استيراد المحادثات القديمة</h2><p className="hint">رفع أرشيف واحد وتصنيف المحادثات على دفعات، ثم مراجعة الحالات قبل تحويلها لبطاقات الأسر.</p></header>
    <section className="card old-chat-panel"><h3>إعدادات التصنيف</h3><p className="hint">اختبار الخدمة الحقيقية معلق لحد تجهيز بيئة الاختبار. نص المحادثات مش بيتبعت للموديل.</p>
      {config&&<><div className="old-chat-grid"><label>مزود التصنيف<select aria-label="مزود التصنيف" value={provider} disabled={busy} onChange={e=>setProvider(e.target.value as Provider)}>{config.available_providers.map(v=><option key={v} value={v}>{modes[v]}</option>)}</select></label><label>حد الاستخدام اليومي<input aria-label="حد التصنيف اليومي" type="number" min={50} max={9000} step={1} value={limit} disabled={busy} onChange={e=>setLimit(Number(e.target.value))}/></label></div><p className="hint">الحالة: {config.ready?'جاهز للتصنيف':'التصنيف موقوف أو مش متظبط'} · الموديل <bdi>{config.model}</bdi></p><button type="button" disabled={busy||!Number.isSafeInteger(limit)||limit<50||limit>9000||(provider===config.provider&&limit===config.daily_neurons)} onClick={saveSettings}>حفظ إعدادات التصنيف</button></>}
      {!config&&!error&&<p role="status">جاري تحميل الإعدادات…</p>}
    </section>
    {error&&<p className="error" role="alert">{error}</p>}{message&&<p role="status" className="note">{message}</p>}
    {config&&!config.upload_enabled&&<p role="status" className="card">الاستيراد مش متاح في البيئة الحالية. هيتفعل بعد الموافقة وتجهيز بيئة الاختبار.</p>}
    {config?.upload_enabled&&<><div className="old-chat-tabs" aria-label="خطوات المحادثات القديمة"><button type="button" aria-pressed={tab==='import'} disabled={busy} onClick={()=>setTab('import')}>رفع الأرشيف</button><button type="button" aria-pressed={tab==='review'} disabled={busy} onClick={()=>{setTab('review');void operation(signal=>refresh(signal));}}>مراجعة التصنيف</button></div>
    <section className="card old-chat-panel"><h3>تقدم الأرشيف</h3>{progress?<><progress aria-label="تقدم رفع الأرشيف" value={staged} max={progress.total||1}/><p>{ltrIsolate(staged.toLocaleString('ar-EG-u-nu-latn'))} من {ltrIsolate(progress.total.toLocaleString('ar-EG-u-nu-latn'))}</p><div className="old-chat-metrics">{(['pending','classified','converted','failed','erased'] as const).map(k=><div key={k}><span>{states[k]}</span><strong>{progress[k].toLocaleString('ar-EG-u-nu-latn')}</strong></div>)}</div></>:<p role="status">مش متاح</p>}<button type="button" disabled={busy} onClick={()=>void operation(signal=>refresh(signal))}>تحديث التقدم</button></section>
    {tab==='import'?<section className="card old-chat-panel"><h3>اختيار الملف أو لصق البيانات</h3><p className="hint">NDJSON: كل سطر محادثة بمفاتيح <bdi>phone, parent_name, raw_text</bdi>. حتى 1800 محادثة و2000 حرف للمحادثة، بدون قص. للاستكمال اختار نفس المصدر ونفس المسؤول.</p>
      <label>ملف المحادثات<input aria-label="ملف المحادثات" type="file" accept=".ndjson,.jsonl,.txt" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value='';clear();if(f)void operation(async signal=>{if(f.size>ARCHIVE_BYTES)throw new ArchiveError();const bytes=await f.arrayBuffer();let content:string;try{content=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw new ArchiveError();}const value=await parseArchive(content);if(!signal.aborted){setArchive(value);setSent(0);}});}}/></label>
      <label>أو الصق المحادثات<textarea aria-label="لصق المحادثات" dir="auto" rows={4} value={source} maxLength={ARCHIVE_BYTES} disabled={busy} onChange={e=>{setSource(e.target.value);setArchive(null);setApproved(false);}}/></label><button type="button" disabled={busy||!source.trim()} onClick={()=>prepare(source)}>معاينة البيانات الملصوقة</button>
      <label>مسؤول البطاقات الجديدة<select aria-label="مسؤول البطاقات الجديدة" value={assignee} disabled={busy||staged>0} onChange={e=>{setAssignee(e.target.value);setApproved(false);}}><option value="">اختار المسؤول</option>{staff.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}{assignee&&!staff.some(s=>s.id===assignee)&&<option value={assignee}>مسؤول الأرشيف السابق</option>}</select></label>
      {archive&&<><p role="status">اتراجع {archive.rows.length.toLocaleString('ar-EG-u-nu-latn')} محادثة. النصوص مش معروضة حفاظًا على الخصوصية.</p><label className="old-chat-check"><input type="checkbox" checked={approved} disabled={busy} onChange={e=>setApproved(e.target.checked)}/> راجعت الملف ومصرح باستخدام البيانات</label><button type="button" disabled={busy||!assignee||!approved} onClick={upload}>رفع / استكمال الأرشيف</button><progress aria-label="تقدم الدفعة الحالية" value={sent} max={archive.rows.length}/></>}
      {busy&&archive&&<button type="button" onClick={stop}>إيقاف الرفع ومسح الملف من الشاشة</button>}</section>:
      <section className="card old-chat-panel"><h3>مراجعة التصنيف</h3><p className="hint">راجع رقم الصف في الملف الأصلي قبل تحويله. التصنيف اقتراح بس، وبيانات بطاقة الأسرة الموجودة مبتتغيرش.</p>{!review?<p role="status">مش متاح</p>:review.rows.length===0?<p role="status">مفيش محادثات في الصفحة دي.</p>:<div className="old-chat-review">{review.rows.map(r=><article key={r.id} className="old-chat-row"><h4>محادثة {Number(r.external_id.slice(-4))+1}</h4><span className="old-chat-state">{states[r.status]??'مش متاح'}</span><dl><dt>التصنيف</dt><dd>{categories[r.ai_category??'']??'مش متاح'}</dd><dt>الأولوية المقترحة</dt><dd>{priority[r.priority??'']??'مش متاح'}</dd>{r.reason_key&&<><dt>السبب</dt><dd>{reasons[r.reason_key]??'مش متاح'}</dd></>}{r.family_id&&<><dt>معرّف بطاقة الأسرة</dt><dd><bdi className="named-id" title={r.family_id}>{r.family_id}</bdi></dd></>}</dl>{r.status==='converted'&&r.family_id&&onOpenFamily&&<button type="button" disabled={busy} onClick={()=>onOpenFamily(r.family_id!)}>فتح بطاقة الأسرة</button>}{r.status==='classified'&&['schedule_interest','price_question'].includes(r.ai_category??'')&&<button type="button" disabled={busy} aria-label={'تحويل المحادثة '+(Number(r.external_id.slice(-4))+1)+' إلى بطاقة'} onClick={()=>convert(r.id)}>تحويل إلى بطاقة</button>}</article>)}</div>}
      <div className="old-chat-tabs"><button type="button" disabled={busy} onClick={()=>void operation(signal=>refresh(signal))}>أول صفحة / تحديث</button>{review?.next&&<button type="button" disabled={busy} onClick={()=>void operation(signal=>refresh(signal,review.next!))}>التالية</button>}</div></section>}
    </>}
  </section>;
}
