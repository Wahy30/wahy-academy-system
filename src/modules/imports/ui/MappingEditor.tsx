import { FIELDS, KINDS, newMapping, widthOf, type ImportKind, type Sheet, type Selection } from './mapping-model';
import { loadMapping, saveMapping, deleteMapping } from './mapping-storage';
import type { Selections } from './normalize';
import { useState } from 'react';
export const KIND_LABELS:Record<ImportKind,string>={teachers:'المدرسين',families:'الأسر',children:'الأطفال',subscriptions:'الاشتراكات'};
export function MappingEditor({sheets,selections,userId,onChange}:{sheets:Sheet[];selections:Selections;userId:string;onChange:(value:Selections)=>void}){
  const [message,setMessage]=useState('');
  const update=(kind:ImportKind,s?:Selection)=>{const next={...selections};if(s)next[kind]=s;else delete next[kind];onChange(next);setMessage('');};
  return <section className="card"><h3>2. ربط الأعمدة</h3><p className="hint">اختار الشيت وصف العناوين والأعمدة لكل نوع. ممكن تختار نفس الشيت لأكتر من نوع. أرقام المراجع هي أرقام الصفوف في نفس الجلسة، مش أسماء أو أكواد قديمة. راجع الربط كل مرة، حتى لو اتحفظ قبل كده.</p>
  {KINDS.map(kind=>{const s=selections[kind],sheet=s&&sheets[s.sheetIndex],m=s?.mapping;
    const change=(patch:Partial<NonNullable<typeof m>>)=>{if(s&&m)update(kind,{...s,mapping:{...m,...patch}});};
    return <fieldset key={kind} className="import-fieldset"><legend>{KIND_LABELS[kind]}</legend>
    <label>الشيت<select aria-label={'sheet '+kind} value={s?.sheetIndex??''} onChange={e=>{const v=e.target.value;update(kind,v===''?undefined:{sheetIndex:Number(v),mapping:newMapping(kind,widthOf(sheets[Number(v)]!))});}}><option value="">مش ضمن الاستيراد</option>{sheets.map((x,i)=><option key={i} value={i}>{x.sheet}</option>)}</select></label>
    {s&&sheet&&m&&<><label>رقم صف العناوين<input type="number" min={1} max={sheet.data.length} value={m.headerRow} onChange={e=>change({headerRow:Number(e.target.value)})}/></label>
    <div className="import-fields">{FIELDS(kind).map(field=><label key={field}><code dir="ltr">{field}</code><select aria-label={kind+' '+field} value={m.bindings[field]??''} onChange={e=>{const bindings={...m.bindings};if(e.target.value==='')delete bindings[field];else bindings[field]=Number(e.target.value);change({bindings});}}><option value="">مش مربوط</option>{Array.from({length:m.width},(_,i)=><option key={i} value={i}>{i+1}، {String(sheet.data[m.headerRow-1]?.[i]??'').slice(0,80)}</option>)}</select></label>)}</div>
    {kind==='subscriptions'&&<><label>وحدة المبلغ<select value={m.moneyUnit} onChange={e=>change({moneyUnit:e.target.value as typeof m.moneyUnit})}><option value="">اختار صراحة</option><option value="major">وحدة العملة الأساسية (دولار / جنيه)</option><option value="minor">وحدة صغرى (سنت / قرش)</option></select></label><label>صيغة تاريخ البداية<select value={m.dateFormat} onChange={e=>change({dateFormat:e.target.value as typeof m.dateFormat})}><option value="">اختار صراحة</option><option value="iso">YYYY-MM-DD (نص)</option><option value="excel">Excel Date</option></select></label><p className="hint">المواعيد: قائمة JSON بمفاتيح weekday (0 = الأحد) و start_local (HH:MM). المنطقة الزمنية من الملف.</p></>}
    {kind==='teachers'&&<label>صيغة المواد واللغات<select value={m.listFormat} onChange={e=>change({listFormat:e.target.value as typeof m.listFormat})}><option value="">اختار لو الحقول مربوطة</option><option value="json">قائمة JSON</option><option value="comma">مفاتيح بفاصلة إنجليزية</option></select></label>}
    {kind==='families'&&<p className="hint">التليفون نص، وتاريخ الخطوة القادمة بصيغة ISO مع Z أو فرق توقيت صريح.</p>}
    <div className="import-actions"><button type="button" onClick={()=>setMessage(saveMapping(userId,m)?'اتحفظ الربط محليًا.':'مش قادر أحفظ الربط.')}>حفظ الربط</button><button type="button" onClick={()=>{const saved=loadMapping(userId,kind,m.width);if(saved){update(kind,{...s,mapping:saved});setMessage('اتحمّل الربط، راجعه قبل المعاينة.');}else setMessage('مفيش ربط متوافق محفوظ.');}}>تحميل الربط</button><button type="button" className="link" onClick={()=>{deleteMapping(userId,kind);setMessage('اتمسح الربط المحفوظ.');}}>مسح المحفوظ</button></div></>}
    </fieldset>;})}{message&&<p role="status">{message}</p>}</section>;
}

import { useEffect, useRef } from 'react';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';
import { readWorkbook } from './excel-adapter';
import { buildPreview, type Preview } from './normalize';
import { ImportPreview } from './ImportPreview';
import { ImportReport } from './ImportReport';
import { makeClient, safeError, validImportId, ImportError, type Report, type Cursor } from './import-client';
import { confirmPreview, RunGate, runImport } from './import-runner';
import './import.css';

export default function Wizard({userId}:{userId:string}){
  const [sheets,setSheets]=useState<Sheet[]>([]),[selections,setSelections]=useState<Selections>({});
  const [preview,setPreview]=useState<Preview|null>(null),[confirmed,setConfirmed]=useState(false),[allowRejected,setAllowRejected]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[session,setSession]=useState(''),[report,setReport]=useState<Report|null>(null),[lookup,setLookup]=useState(''),[lookupError,setLookupError]=useState('');
  const [locked,setLocked]=useState(false),[uncertainCreate,setUncertainCreate]=useState(false);
  const revision=useRef(0),confirmedRevision=useRef(-1),controller=useRef<AbortController|null>(null),gate=useRef(new RunGate());
  const invalidate=()=>{revision.current++;confirmedRevision.current=-1;setPreview(null);setConfirmed(false);setAllowRejected(false);};
  const clearInput=()=>{invalidate();setSheets([]);setSelections({});};
  // B8-12: سبب واحد وخطوة واحدة لزرار فتح التقرير.
  const reportReason = session ? null
    : !lookup.trim() ? 'اكتب رقم الاستيراد.'
    : !validImportId(lookup.trim()) ? 'رقم الاستيراد مش صحيح. راجع الرقم من «التقرير الدائم» تحت.'
    : preview ? 'فيه معاينة مفتوحة. اقفلها الأول عشان تفتح تقرير استيراد تاني.'
    : null;
  const clearAll=()=>{clearInput();setSession('');setReport(null);setLookup('');setLocked(false);setUncertainCreate(false);setError('');};
  useEffect(()=>()=>{controller.current?.abort();controller.current=null;},[]);
  async function operation(fn:(signal:AbortSignal)=>Promise<void>){
    try{await gate.current.run(async()=>{
      const c=new AbortController();controller.current=c;setBusy(true);setError('');
      try{await fn(c.signal);}
      catch(e){if(!c.signal.aborted){setError(safeError(e));if(e instanceof ImportError&&[401,403].includes(e.status)){clearInput();setReport(null);setLocked(true);}}}
      finally{if(controller.current===c){controller.current=null;setBusy(false);}}
    });}catch(e){setError(safeError(e));}
  }
  const stop=()=>{controller.current?.abort();controller.current=null;setBusy(false);clearInput();setLocked(true);setReport(null);setError('cancelled');};
  const start=()=>void operation(async signal=>{
    const approved=confirmPreview(preview,revision.current,confirmedRevision.current,allowRejected,confirmed);
    setLocked(true);
    let created=!!session;
    try{
      const result=await runImport({client:makeClient(signal),signal,confirmed:approved,sessionId:session||undefined,onSession:id=>{if(!signal.aborted){created=true;setSession(id);setLookup(id);}},onReport:r=>{if(!signal.aborted)setReport(r);}});
      if(!signal.aborted&&result.status==='completed')clearInput();
    }catch(e){if(!created&&!signal.aborted){setUncertainCreate(true);clearInput();}throw e;}
  });
  // Gemini-98: رقم تقرير غلط بيظهر رسالة عربية جنب خانة الـ Import ID، مش كود خام تحت كارت الإكسل
  const LOOKUP_MISS='مفيش تقرير بالرقم ده. اتأكد من رقم الاستيراد وجرب تاني.';
  const fetchReport=(cursor?:Cursor)=>void operation(async signal=>{
    const id=session||lookup.trim();
    if(!validImportId(id)){setLookupError(LOOKUP_MISS);return;}
    try{
      const r=await makeClient(signal).report(id,cursor);
      if(!signal.aborted){setLookupError('');if(!session)clearInput();setReport(r);setSession(id);setLocked(true);}
    }catch(e){
      if(!signal.aborted&&e instanceof ImportError&&(e.message==='not_found'||e.message==='validation')){setLookupError(LOOKUP_MISS);return;}
      throw e;
    }
  });
  return <div className="import-screen">
    <p className="hint">الملف بيتقري على جهازك بس. السيستم بيستقبل الصفوف المحولة بعد موافقتك. استخدم نسخة Values Only بدون بيانات محذوفة أو معادلات.</p>
    <section className="card"><h3>1. اختيار ملف Excel</h3><p className="hint">الحد الأقصى: 10 ميجا / 5,000 صف / 100 عمود. الاستيراد ممكن يستغرق وقت طويل حسب عدد المهام المجدولة.</p>
    <input aria-label="ملف Excel" type="file" accept=".xlsx" disabled={busy||locked} onChange={e=>{const file=e.target.files?.[0];e.target.value='';clearInput();setReport(null);if(file)void operation(async signal=>{const result=await readWorkbook(file,signal);if(!signal.aborted)setSheets(result);});}}/>
    {sheets.length>0&&<p role="status">اتقرت {sheets.length} شيت.</p>}
    {busy&&<button type="button" onClick={stop}>إيقاف ومسح الملف من الواجهة</button>}
    {busy&&<p role="status">جاري التنفيذ… السيستم بيعالج الصفوف على دفعات كل خمس دقايق تقريبًا، والتقرير بيتحدث أول بأول. الزرار مقفول لحد ما الجلسة تخلص. لو قفلت الصفحة، السيستم بيكمّل الجلسة لوحده بعد ما كل الصفوف تتعالج.</p>}
    {error&&<p className="error" role="alert" dir="ltr">{safeError(new Error(error))}</p>}
    {uncertainCreate&&<p className="error">نتيجة إنشاء الجلسة مش مؤكدة. متبدأش استيراد جديد قبل مراجعة الإدارة. مفيش إعادة تلقائية.</p>}</section>
    {!!sheets.length&&!locked&&!busy&&<><MappingEditor sheets={sheets} selections={selections} userId={userId} onChange={v=>{invalidate();setSelections(v);}}/><button type="button" onClick={()=>{invalidate();setPreview(buildPreview(sheets,selections));}}>معاينة</button></>}
    {preview&&<><fieldset disabled={busy||locked} className="import-fieldset"><ImportPreview key={revision.current} preview={preview} confirmed={confirmed} allowRejected={allowRejected} onAllow={v=>{setAllowRejected(v);setConfirmed(false);confirmedRevision.current=-1;}} onConfirm={v=>{setConfirmed(v);confirmedRevision.current=v?revision.current:-1;}}/></fieldset>
    <button type="button" disabled={busy||!confirmed||uncertainCreate} onClick={start}>{session?'استكمال نفس الجلسة':'تنفيذ الاستيراد'}</button></>}
    <section className="card"><h3>4. التقرير الدائم</h3><p className="hint">احتفظ برقم الجلسة في مكان آمن. إعادة فتح التقرير مش بتكمّل إرسال ملف مقفول أو ملغي.</p>
    {session?<p>رقم الاستيراد: <code dir="ltr">{session}</code></p>:<><label>رقم الاستيراد<input dir="ltr" value={lookup} disabled={busy||!!preview} onChange={e=>{setLookup(e.target.value);setLookupError('');}} maxLength={80}/></label>{lookupError&&<p className="error" role="alert">{lookupError}</p>}</>}
    {/* B8-12: أول شرط ناقص بس. */}
    {reportReason && <DisabledReason id="import-report-reason">{reportReason}</DisabledReason>}
    <div className="import-actions"><button disabled={busy||(!session&&!validImportId(lookup.trim()))||(!session&&!!preview)} onClick={()=>fetchReport()} {...reasonAttrs(reportReason, 'import-report-reason')}>فتح / تحديث التقرير</button><button className="link" disabled={busy||uncertainCreate} onClick={clearAll}>مسح الشاشة وبدء جلسة جديدة</button></div></section>
    {report&&<ImportReport report={report} busy={busy} onNext={()=>{if(report.next)fetchReport(report.next);}} onRefresh={()=>fetchReport()}/>}
  </div>;
}
