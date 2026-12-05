import '../billing.css';
import { useEffect,useRef,useState } from 'react';
import { SearchInput, useDebouncedValue } from '../../../../web/search';
import { useFinanceHeadingFocus } from '../useFinanceHeadingFocus';
import { accessKey,canOpenPage } from '../../../../web/access';
import type { Me } from '../../../../web/api';
import type { ApiErrorCode } from '../../../../contracts/api';
import { EmptyState,LoadingState,PageHeader,ErrorState } from '../../../../web/components';
import { DisabledReason,reasonAttrs } from '../../../../web/disabled-reason';
import { useResource } from '../../../../web/useResource';
import { formatInstant } from '../../../../web/format';
import { useMutation,type MutationResult } from '../../../../web/useMutation';
import { policy,families,familyData,saveDraft,readDraft,reviseDraft,cancelDraft,confirmDraft,InvoiceConfirmValidation,invoiceConflictMessage,CREATE_CONFLICT,RECORD_CONFLICT } from './client';
import { currentPeriod,decimalMinor,decimalText,overlaps,percent,preview,sameFacts,dateProblem,confirmationProblem } from './validation';
import { InvoicePreview } from './InvoicePreview';
import { InvoiceReceipt } from './InvoiceReceipt';
import { siblingLineDiscounts } from '../../../../shared/sibling-discount';
import type { Discount,DraftInput,DraftView,Facts,FamilyData,InvoiceSubscription,LineEdit,Policy,Reason } from './types';
import { loadLocalDraft,storeLocalDraft,dropLocalDraft } from '../../../../web/local-drafts';
import { parseHash,toHash } from '../../../../web/hash-route';
import { Chatter } from '../../../chatter/ui/Chatter';
function Unavailable({retry}:{retry?:()=>void}){return <div className="invoice-state invoice-unavailable" role="alert"><h3>خدمة إصدار الفواتير مش متاحة</h3><p>مش قادرين نوصل للبيانات المطلوبة، أو الخدمة مش مفعّلة لحسابك دلوقتي. ما اتفترضتش أي مبالغ.</p>{retry&&<button type="button" className="invoice-secondary" onClick={retry}>تحديث البيانات</button>}</div>;}
const reasons:Record<Reason,string>={correction:'تصحيح',duplicate:'فاتورة مكررة',service_cancelled:'إلغاء الخدمة',other:'سبب تاني'};
function ReadFailure({code,message,retry}:{code:ApiErrorCode;message:string;retry:()=>void}){return ['forbidden','not_found','csrf','unauthorized','internal'].includes(code)?<Unavailable retry={retry}/>:<ErrorState message={code==='conflict'?RECORD_CONFLICT:message} retry={retry}/>;}
function InvoiceSteps({step}:{step:1|2|3}){return <ol className="invoice-steps" aria-label="خطوات إصدار الفاتورة">{['1 الأسرة','2 إعداد ومعاينة','3 تأكيد وإصدار'].map((label,i)=><li key={label} aria-current={step===i+1?'step':undefined}>{label}</li>)}</ol>;}
function ReasonSelect({value,onChange}:{value:Reason|'';onChange:(v:Reason|'')=>void}){return <label>سبب التعديل أو الإلغاء<select value={value} onChange={e=>onChange(e.target.value as Reason|'')}><option value="">اختار السبب</option>{Object.entries(reasons).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>;}
function DiscountFields({label,mode,value,onMode,onValue,context}:{label:string;mode:Discount['mode'];value:string;onMode:(v:Discount['mode'])=>void;onValue:(v:string)=>void;context?:string}){
  const valueLabel=(mode==='bps'?'نسبة ':'مبلغ ')+label+(mode==='bps'?' (%)':'');
  return <div className="invoice-line-grid"><label>{'نوع '+label}<select aria-label={context?'نوع '+label+'، '+context:undefined} value={mode} onChange={e=>onMode(e.target.value as Discount['mode'])}><option value="amount">مبلغ</option><option value="bps">نسبة مئوية</option></select></label><label>{valueLabel}<input aria-label={context?valueLabel+'، '+context:undefined} dir="ltr" inputMode="decimal" value={value} onChange={e=>onValue(e.target.value)}/></label></div>;
}
export function IssueInvoice({me,initialFamilyId,initialDraftId,onIssued}:{me:Me;initialFamilyId?:string;initialDraftId?:string;onIssued?:(invoiceId:string)=>void}){if(!canOpenPage(me,'issueInvoice'))return <Unavailable/>;return <Screen key={JSON.stringify([me.user.id,accessKey(me)])} me={me} initialFamilyId={initialFamilyId} initialDraftId={initialDraftId} onIssued={onIssued}/>;}
type PickDraft={v:1;at:string;family:string};
// initialFamilyId: لينك «تعديل المسودة» من قائمة الفواتير بيفتح المحرر على الأسرة مباشرة من غير اختيار (طلب أحمد 2:20 ص)
function Screen({me,initialFamilyId,initialDraftId,onIssued}:{me:Me;initialFamilyId?:string;initialDraftId?:string;onIssued?:(invoiceId:string)=>void}){
  const pickKey='wahy.draft.issueInvoicePick.'+me.user.id; // الأسرة المختارة بتفضل بعد الريفرش (مسودة محلية لكل مستخدم)
  const p=useResource('invoice-policy',s=>policy(me,s)),[family,setFamily]=useState<string|null>(()=>initialFamilyId??loadLocalDraft<PickDraft>(pickKey)?.family??null),picked=useRef(false);
  useEffect(()=>{if(initialFamilyId)storeLocalDraft(pickKey,{v:1,at:new Date().toISOString(),family:initialFamilyId});},[pickKey,initialFamilyId]);
  const pick=(id:string)=>{picked.current=true;storeLocalDraft(pickKey,{v:1,at:new Date().toISOString(),family:id});setFamily(id);};
  const unpick=()=>{dropLocalDraft(pickKey);setFamily(null);window.history.replaceState(window.history.state,'','#/issueInvoice');};
  // initialDraftId: لينك «تعديل المسودة» بيحمّل مسودة محددة من الخادم بقيمها (Gemini 121) — والعنوان بيقول إنك بتعدّل مسودة قائمة مش فاتورة جديدة
  return <section dir="rtl" className="invoice-screen"><PageHeader title={initialDraftId?'تعديل مسودة فاتورة':'إصدار فاتورة'}><p>{initialDraftId?'مسودة قائمة بقيمها المحفوظة في النظام. التأكيد والإصدار من مراجعة المسودة بعد الحفظ.':'فاتورة مبيعات للأسرة عن اشتراكات محددة. مفيش تسجيل دفعة من الشاشة دي.'}</p></PageHeader>
    {p.resource.status==='error'?<ReadFailure code={p.resource.code} message={p.resource.message} retry={p.reload}/>:p.resource.status!=='ready'?<div className="invoice-state"><LoadingState/></div>:family?<FamilyScreen key={family+':'+(initialDraftId??'')} me={me} id={family} draftId={initialDraftId} policy={p.resource.data} back={unpick} onIssued={onIssued}/>:<><InvoiceSteps step={1}/><FamilyPicker me={me} restoreFocus={picked.current} onPick={pick}/></>}
  </section>;
}
function FamilyPicker({me,onPick,restoreFocus}:{me:Me;onPick:(id:string)=>void;restoreFocus:boolean}){
  const [cursors,setCursors]=useState<string[]>([]),[search,setSearch]=useState('');
  // بحث الاسم بالكومبوننت المشترك وعلى السيرفر على كل الأسر.
  const query=useDebouncedValue(search.trim());
  useEffect(()=>{setCursors([]);},[query]);
  const r=useResource(JSON.stringify([cursors,query]),s=>families(me,s,cursors.at(-1),query));
  const heading=useFinanceHeadingFocus('family-picker',restoreFocus);
  return <section className="invoice-panel"><h3 ref={heading} tabIndex={-1}>1 · اختيار الأسرة</h3><SearchInput label="بحث بالاسم" value={search} onChange={setSearch} placeholder="اكتب اسم الأسرة"/>{r.resource.status==='error'?<ReadFailure code={r.resource.code} message={r.resource.message} retry={r.reload}/>:r.resource.status!=='ready'?<LoadingState/>:<><div className="invoice-cards">{r.resource.data.rows.map(f=><article className="invoice-line" key={f.id}><strong title={f.id}>{f.name??'أسرة بدون اسم'}</strong><button type="button" className="invoice-secondary" aria-label={'اختيار الأسرة، '+(f.name??'أسرة بدون اسم')} onClick={()=>onPick(f.id)}>اختيار الأسرة</button></article>)}</div>{!r.resource.data.rows.length&&<EmptyState message={query?'مفيش أسر مطابقة للبحث.':'مفيش أسر في الصفحة دي.'}/>}<div className="invoice-actions">{(()=>{const why=!cursors.length&&!r.resource.data.next?'مفيش صفحات تانية.':!cursors.length?'دي أول صفحة.':!r.resource.data.next?'مفيش صفحة تالية.':null;return <><button type="button" className="invoice-secondary" disabled={!cursors.length} {...reasonAttrs(why,'invoice-picker-reason')} onClick={()=>setCursors(c=>c.slice(0,-1))}>السابقة</button><button type="button" className="invoice-secondary" disabled={!r.resource.data.next} {...reasonAttrs(why,'invoice-picker-reason')} onClick={()=>{const next=r.resource.status==='ready'?r.resource.data.next:null;if(next)setCursors(c=>[...c,next]);}}>التالية</button>{why&&<DisabledReason id="invoice-picker-reason">{why}</DisabledReason>}</>;})()}</div></>}</section>;
}
function FamilyScreen({me,id,draftId,policy:p,back,onIssued}:{me:Me;id:string;draftId?:string;policy:Policy;back:()=>void;onIssued?:(invoiceId:string)=>void}){
  const r=useResource(id,s=>familyData(me,id,s)),d=useResource(draftId??null,s=>readDraft(me,draftId!,s));
  if(r.resource.status==='error')return <><ReadFailure code={r.resource.code} message={r.resource.message} retry={r.reload}/><button type="button" className="invoice-secondary" onClick={back}>اختيار أسرة أخرى</button></>;
  if(r.resource.status!=='ready')return <div className="invoice-state"><LoadingState/></div>;
  if(draftId){
    if(d.resource.status==='error')return <><ReadFailure code={d.resource.code} message={d.resource.message} retry={d.reload}/><button type="button" className="invoice-secondary" onClick={back}>اختيار أسرة أخرى</button></>;
    if(d.resource.status!=='ready')return <div className="invoice-state"><LoadingState/></div>;
    const draft=d.resource.data;
    if(draft.family_id!==id)return <section className="invoice-state" role="alert"><h4>المسودة دي مش للأسرة دي</h4><p>الرابط ده بتاع مسودة لأسرة تانية. الإصدار موقوف. افتح المسودة من قائمة الفواتير.</p><button type="button" className="invoice-secondary" onClick={back}>اختيار أسرة أخرى</button></section>; // Gemini 16/ChatGPT 11: من غير المطابقة دي جهاز تاني كان ممكن يفتح شاشة إصدار على مسودة غلط
    if(draft.status!=='draft')return <section className="invoice-state" role="alert"><h4>المسودة ما بقتش متاحة</h4><p>المسودة دي اتقفلت أو اتأكدت من مكان آخر. ممنوع تعديلها من هنا.</p><button type="button" className="invoice-secondary" onClick={back}>اختيار أسرة أخرى</button></section>;
    return <Editor me={me} data={r.resource.data} policy={p} back={back} fromDraft={draft} onIssued={onIssued}/>;
  }
  return <Editor me={me} data={r.resource.data} policy={p} back={back} onIssued={onIssued}/>;
}
type Review={input:DraftInput;facts:Facts};
type Saved={id:string;facts:Facts};
type LocalInvoiceDraft={v:1;at:string;period:{start:string;end:string};due:string;edits:Record<string,LineEdit>;mode:Discount['mode'];discount:string;saved:Saved|null;editing:boolean};
const isLineEdit=(x:unknown):x is LineEdit=>!!x&&typeof x==='object'&&typeof (x as LineEdit).amount==='string'&&((x as LineEdit).source==='subscription'||(x as LineEdit).source==='manual')&&((x as LineEdit).discountMode==='amount'||(x as LineEdit).discountMode==='bps')&&typeof (x as LineEdit).discountValue==='string';
/** تحقق شكل المسودة (M9/D13): أي حقل اتغير طرازه بعد ديبلوي ← المسودة تتساقط كلها بأمان بدل ما الفورم يكسر على حقول ناقصة. */
const validInvoiceDraft=(x:unknown):boolean=>{const d=x as LocalInvoiceDraft;return !!d&&typeof d==='object'
  &&!!d.period&&typeof d.period==='object'&&typeof d.period.start==='string'&&typeof d.period.end==='string'
  &&typeof d.due==='string'&&!!d.edits&&typeof d.edits==='object'&&!Array.isArray(d.edits)&&Object.values(d.edits).every(isLineEdit)
  &&(d.mode==='amount'||d.mode==='bps')&&typeof d.discount==='string'
  &&(d.saved===null||(!!d.saved&&typeof d.saved==='object'&&typeof d.saved.id==='string'&&!!d.saved.facts&&typeof d.saved.facts==='object'))
  &&typeof d.editing==='boolean';};
/** قيم محرر التعديل من مسودة الخادم (Gemini 121): الفترة والاستحقاق والخصم الإضافي وبنود المسودة نفسها — مش افتراضيات فاتورة جديدة. الخصومات بتتعرض زي ما اتحفظت (auto:false) ومفيش إعادة حساب أخوات تلقائية تغطي عليها. */
function editsFromDraft(draft:DraftView,data:FamilyData):Record<string,LineEdit>{
  const out:Record<string,LineEdit>={};
  for(const l of draft.lines){const sub=data.subscriptions.find(s=>s.id===l.subscription_id);out[l.subscription_id]={amount:decimalText(l.amount),source:sub&&sub.agreedAmount===l.amount?'subscription':'manual',discountMode:l.discount_mode,discountValue:decimalText(l.discount_value),auto:false};}
  return out;
}
function Editor({me,data,policy:p,back,fromDraft,onIssued}:{me:Me;data:FamilyData;policy:Policy;back:()=>void;fromDraft?:DraftView;onIssued?:(invoiceId:string)=>void}){
  const draftKey='wahy.draft.issueInvoice.'+me.user.id+'.'+data.family.id; // مسودة محلية لكل مستخدم + لكل أسرة (تسجيل = فاتورة جديدة للأسرة)
  const boot=useRef<LocalInvoiceDraft|null|undefined>(undefined);if(boot.current===undefined)boot.current=fromDraft?null:loadLocalDraft<LocalInvoiceDraft>(draftKey,validInvoiceDraft,24*60*60*1000); // fromDraft: قيم الخادم بتكسب على أي مسودة محلية للأسرة (جهاز تاني ممكن يكون عنده مسودة محلية مختلفة) — والمسودة المحلية 24 ساعة بس (سعر الاشتراك ممكن يتغير)
  const restored=boot.current;
  const [period,setPeriod]=useState(()=>fromDraft?{start:fromDraft.period_start,end:fromDraft.period_end}:(restored?.period??currentPeriod())),[due,setDue]=useState(()=>fromDraft?fromDraft.due_date:(restored?.due??'')),[edits,setEdits]=useState<Record<string,LineEdit>>(()=>fromDraft?editsFromDraft(fromDraft,data):(restored?.edits??{})),[mode,setMode]=useState<Discount['mode']>(()=>fromDraft?fromDraft.discount_mode:(restored?.mode??'amount')),[discount,setDiscount]=useState(()=>fromDraft?decimalText(fromDraft.discount_value):(restored?.discount??'0')),[reason,setReason]=useState<Reason|''>(''),[review,setReview]=useState<Review|null>(null),[saved,setSaved]=useState<Saved|null>(()=>fromDraft?{id:fromDraft.id,facts:fromDraft}:(restored?.saved??null)),[editing,setEditing]=useState(()=>fromDraft?true:(restored?.editing??true)),[receipt,setReceipt]=useState<string|null>(null),[cancelled,setCancelled]=useState(false),[message,setMessage]=useState<string|null>(null),[unavailable,setUnavailable]=useState(false);
  const [dirty,setDirty]=useState(false),[restoredAt,setRestoredAt]=useState<string|null>(()=>restored?.at??null),[issuedElsewhere,setIssuedElsewhere]=useState<string|null>(null);
  useEffect(()=>{if((dirty||restoredAt!==null)&&!receipt&&!cancelled&&!issuedElsewhere)storeLocalDraft(draftKey,{v:1,at:new Date().toISOString(),period,due,edits,mode,discount,saved,editing});},[dirty,restoredAt,issuedElsewhere,draftKey,period,due,edits,mode,discount,saved,editing,receipt,cancelled]); // M1: فتح فورم جديد مبيخزنش قبل أول تعديل (الفترة الافتراضية مترجعش قديمة)؛ لكن مسودة مستعادة بتتكتب مع كل تغيير حالة — وإلا حفظ مسودة على الخادم بعد استعادة مكانش بيتسجل محليًا وبيخلق مسودة تانية بعد التحديث (A2)
  function discardRestored(){dropLocalDraft(draftKey);setPeriod(currentPeriod());setDue('');setEdits({});setMode('amount');setDiscount('0');setSaved(null);setEditing(true);setReview(null);setReason('');setDirty(false);setRestoredAt(null);}
  const attempt=useRef<{key:string;review:Review}|null>(null),[createConflict,setCreateConflict]=useState(false);
  const mutation=useMutation(),busy=mutation.pending||mutation.uncertain,read=useResource(saved?.id??null,s=>readDraft(me,saved!.id,s)),remote=read.resource.status==='ready'?read.resource.data:null,matched=!!(saved&&remote&&sameFacts(saved.facts,remote)),issued=receipt??(matched&&remote?.status==='confirmed'?remote.invoice_id:null);
  useEffect(()=>{ // M2: مسودة الخادم اتلغت/اتأكدت/اتحذفت من مكان تاني ← رجوع لفورم نضيف مع إعلام، مش شاشة عالقة على مُعرّف ميت
    if(!saved||receipt)return;const st=read.resource; // receipt: تأكيدنا إحنا — الشاشة بتعرض الإيصال، ممنوع نلمس الحالة (A1c)
    if(st.status==='ready'&&remote&&remote.status==='confirmed'&&!matched){ // اتأكدت من مكان/شخص تاني: ممنوع فورم فاضي لنفس الأسرة (خطر فاتورة مكررة) — شاشة نهائية بتقول إنها اتصدرت (A1a)
      dropLocalDraft(draftKey);setIssuedElsewhere(remote.invoice_id);setDirty(false);setRestoredAt(null);return;
    }
    const dead=(st.status==='error'&&(st.code==='not_found'||st.code==='validation'))||(st.status==='ready'&&remote&&remote.status!=='draft'&&remote.status!=='confirmed'); // validation: المُعرّف نفسه ميت. forbidden مش موت: تغيير صلاحية ميمسحش شغل المستخدم — بيظهر خطأ القراءة والمسودة بتفضل (A1d)
    if(!dead)return;
    dropLocalDraft(draftKey);setSaved(null);setEditing(true);setReview(null);setReason('');setMessage('المسودة المحفوظة ما بقتش متاحة (اتلغت من مكان تاني). فتحنالك فورم جديد.');setDirty(false);setRestoredAt(null);
  },[read.resource,remote,matched,saved,draftKey,receipt]);
  const confirmProblem=remote?.status==='draft'?confirmationProblem(remote,p):null;
  const heading=useFinanceHeadingFocus(issued?'issued':cancelled?'cancelled':editing?review?'preview':'edit':'saved',true);
  const chosen=data.subscriptions.filter(s=>Object.hasOwn(edits,s.id)),currency=chosen[0]?.currency??null,eligible=(s:InvoiceSubscription)=>overlaps(s.start,s.end,period.start,period.end),locked=busy||unavailable||createConflict;
  const siblingRecomputed=useRef(false); // A3: خصم الأخوات التلقائي بيتعاد حسابه بعد الاستعادة أول ما السياسة والبيانات توصل (القيمة المحفوظة ممكن تكون قديمة)
  useEffect(()=>{if(restoredAt!==null&&!siblingRecomputed.current){siblingRecomputed.current=true;setEdits(old=>withSibling(old));}},[restoredAt]); // eslint-disable-line react-hooks/exhaustive-deps — الشاشة الداخلية بتترندر بس لما السياسة والبيانات يكونوا جاهزين
  const drifted=restoredAt!==null?chosen.filter(s=>{const e=edits[s.id];if(!e||e.source!=='subscription'||s.agreedAmount===null)return false;const stored=decimalMinor(e.amount);return stored!==null&&stored!==s.agreedAmount;}):[]; // A3: سعر بند من الاشتراك اتغير من وقت حفظ المسودة
  function toggle(s:InvoiceSubscription){
    if(locked)return;setMessage(null);setDirty(true);
    if(Object.hasOwn(edits,s.id)){setEdits(old=>{const next={...old};delete next[s.id];return withSibling(next);});return;}
    if(!s.currency){setMessage('عملة الاشتراك مش متاحة، ومينفعش تختار البند ده.');return;}
    if((currency&&currency!==s.currency)||(saved&&saved.facts.currency!==s.currency)){setMessage('مينفعش تجمع اشتراكات بعملات مختلفة في فاتورة واحدة.');return;}
    if(chosen.length>=20){setMessage('الحد الأقصى 20 اشتراك في الفاتورة.');return;}
    setEdits(old=>withSibling({...old,[s.id]:{amount:s.agreedAmount===null?'':decimalText(s.agreedAmount),source:s.agreedAmount===null?'manual':'subscription',discountMode:'amount',discountValue:'0',auto:true}}));
  }
  // Sibling discount (Q39): recomputed for lines still on the automatic value; a manual discount edit turns it off for that line.
  const siblingOn=!!p.sibling&&p.sibling.mode!=='off',activeCount=data.subscriptions.filter(eligible).length;
  function withSibling(next:Record<string,LineEdit>):Record<string,LineEdit>{
    if(!siblingOn)return next;const cur=data.subscriptions.find(x=>Object.hasOwn(next,x.id))?.currency;if(!cur)return next;
    const lines=Object.entries(next).flatMap(([id,l])=>{const a=decimalMinor(l.amount);return a===null?[]:[{subscription_id:id,amount:a}];});
    const d=siblingLineDiscounts(p.sibling!,cur,activeCount,lines),out={...next};
    for(const [id,l] of Object.entries(next))if(l.auto!==false)out[id]={...l,discountMode:'amount',discountValue:decimalText(d.get(id)??0),auto:true};
    return out;
  }
  function change(id:string,patch:Partial<LineEdit>){setDirty(true);setEdits(old=>{const next={...old,[id]:{...old[id]!,...patch,...('discountValue' in patch||'discountMode' in patch?{auto:false}:{})}};return 'amount' in patch?withSibling(next):next;});setMessage(null);}
  const alertRef=useRef<HTMLDivElement>(null);
  // الرسالة فوق والزر تحت؛ على الموبايل كانت بتتكتب برا الشاشة والزر يبان ميت. بنوصّل المستخدم لها.
  useEffect(()=>{if(message)alertRef.current?.scrollIntoView?.({block:'center'});},[message]);
  function prepare(){
    setMessage(null);if(locked){setMessage(unavailable?'خدمة الفواتير مش متاحة دلوقتي. حاول تاني بعد شوية.':createConflict?'فيه فاتورة أو مسودة موجودة لنفس الأسرة والفترة. افتحها بدل ما تعمل واحدة جديدة.':'فيه عملية جارية، استنى لحظة وحاول تاني.');return;}const dates=dateProblem(period.start,period.end,due);if(dates){setMessage(dates);return;}
    if(!currency||!chosen.length||chosen.some(s=>!eligible(s)||s.currency!==currency)){setMessage('اختار اشتراكات جوه الفترة وبعملة واحدة.');return;}
    if(saved&&(currency!==saved.facts.currency||period.start!==saved.facts.period_start||period.end!==saved.facts.period_end||!reason)){setMessage('راجع سبب التعديل. مينفعش تغيّر الأسرة أو العملة أو الفترة في مسودة محفوظة.');return;}
    const value=decimalMinor(discount),lines=chosen.map(s=>({subscription_id:s.id,currency:s.currency!,amount:decimalMinor(edits[s.id]!.amount),discount:{mode:edits[s.id]!.discountMode,value:decimalMinor(edits[s.id]!.discountValue)}}));
    if(value===null||lines.some(l=>l.amount===null||l.discount.value===null)){setMessage('راجع المبالغ والخصومات. القيمة الناقصة مش صفر.');return;}
    const input:DraftInput={family_id:data.family.id,period_start:period.start,period_end:period.end,due_date:due,currency,discount:{mode,value},lines:lines.map(l=>({...l,amount:l.amount!,discount:{...l.discount,value:l.discount.value!}}))};
    const result=preview(input,p);if(!result.ok){setMessage(result.message);return;}setReview({input,facts:result.facts});
  }
  function outcome(result:MutationResult<string>,validationMessage?:string,conflictMessage?:string){
    if(result.status==='error'){if(result.code==='forbidden'||result.code==='not_found'||result.code==='csrf'){setUnavailable(true);return;}
      setMessage(result.code==='conflict'?(conflictMessage??RECORD_CONFLICT):result.code==='validation'&&validationMessage?validationMessage:result.message);}
    if(result.status==='uncertain'){setUnavailable(true);setMessage('نتيجة العملية مش مؤكدة. متبعتهاش تاني. راجع السجل المحاسبي الأول.');}
  }
  async function persist(retry=false){
    if(!review||!editing||(saved&&!reason)||(!retry&&locked)||(retry&&(!mutation.uncertain||mutation.pending||saved||!attempt.current||createConflict||unavailable)))return;
    if(retry)mutation.resetAfterReview();setMessage(null);
    const snapshot=retry?attempt.current!.review:review,previous=saved;let conflictMessage:string|undefined;
    const result=await mutation.run(async s=>{try{
      if(previous)return await reviseDraft(me,previous.id,snapshot.input,p,reason as Reason,s);
      if(!attempt.current)attempt.current={key:crypto.randomUUID(),review:snapshot};
      if(attempt.current.review!==snapshot)throw new Error('invoice attempt facts changed');
      return await saveDraft(me,attempt.current.review.input,p,attempt.current.key,s);
    }catch(e){conflictMessage=invoiceConflictMessage(e);throw e;}});
    if(result.status==='success'){attempt.current=null;setSaved({id:result.data,facts:snapshot.facts});setEditing(false);setReview(null);setReason('');
      if(previous&&previous.id!==result.data){const current=parseHash(window.location.hash);if(current?.args.draft===previous.id)window.history.replaceState(window.history.state,'',toHash({...current,args:{...current.args,draft:result.data}}));} // المراجعة بتنشئ مسودة جديدة: الهاش يتبع المُعرّف الجديد وإلا الريفرش يفتح القديمة الملغاة (Dot/Codex)
      return;}
    if(!previous&&result.status==='uncertain'&&attempt.current){setMessage('نتيجة حفظ المسودة مش مؤكدة. تقدر تعيد نفس محاولة الحفظ بنفس المفتاح والبيانات من غير ما تغيّرها.');return;}
    if(!previous&&result.status==='error'&&result.code==='conflict'){setCreateConflict(true);setMessage(conflictMessage??CREATE_CONFLICT);return;}
    if(!previous&&result.status==='error'){if(retry){setCreateConflict(true);setMessage('تعذر استرداد نتيجة محاولة الحفظ السابقة. راجع السجل المحاسبي قبل ما تعمل مسودة تانية.');if(['forbidden','not_found','csrf'].includes(result.code))setUnavailable(true);return;}attempt.current=null;}
    outcome(result,undefined,conflictMessage);
  }
  async function issue(){if(!saved||!matched||remote?.status!=='draft'||editing||locked||issued||confirmProblem)return;setMessage(null);
    let validationMessage:string|undefined,conflictMessage:string|undefined;
    const result=await mutation.run(async s=>{try{return await confirmDraft(me,remote,s);}catch(e){if(e instanceof InvoiceConfirmValidation)validationMessage=e.safeMessage;conflictMessage=invoiceConflictMessage(e);throw e;}});
    if(result.status==='success'){dropLocalDraft(draftKey);dropLocalDraft('wahy.draft.issueInvoicePick.'+me.user.id);setReceipt(result.data);onIssued?.(result.data);}else outcome(result,validationMessage,conflictMessage); // الإصدار الناجح بيمسح المسودة المحلية (D4) وبيرجع الفورم للبداية في الزيارة الجاية
  }
  async function cancel(){if(!saved||remote?.status!=='draft'||editing||locked||!reason)return;setMessage(null);
    const result=await mutation.run(s=>cancelDraft(me,saved.id,reason as Reason,s));if(result.status==='success'){dropLocalDraft(draftKey);setCancelled(true);}else outcome(result); // الإلغاء الناجح بيمسحها (D6)
  }
  if(issued&&saved)return <InvoiceReceipt id={issued} reference={fromDraft?.reference??undefined} facts={saved.facts} data={data} edits={edits} headingRef={heading}/>;
  if(issuedElsewhere)return <section className="invoice-state" role="alert"><h4>الفاتورة اتصدرت من مكان آخر</h4><p>اتأكدت واتصدرت فاتورة للأسرة دي والفترة دي من جهاز أو مستخدم تاني. ممنوع تصدر فاتورة تانية لنفس الفترة من هنا.</p><p>رقم الفاتورة: <bdi className="invoice-id" dir="ltr">{issuedElsewhere}</bdi></p><button type="button" className="invoice-secondary" onClick={()=>{setIssuedElsewhere(null);back();}}>العودة لاختيار أسرة</button></section>;
  if(cancelled)return <section className="invoice-state"><h3 ref={heading} tabIndex={-1} role="status">المسودة اتلغت</h3><button type="button" className="invoice-secondary" onClick={back}>اختيار أسرة</button></section>;
  // قرار الأغلبية 5 ديسمبر: الشاتر عمود يمين فوق 1400px وتحت الفورم تحت كده — نفس ترتيب صفحة الفاتورة.
  const chatterDraftId = saved?.id ?? fromDraft?.id ?? null;
  return <div className="invoice-doc-layout">
    <div className="invoice-main-col"><InvoiceSteps step={editing?2:3}/>
    <section className="invoice-panel" aria-busy={mutation.pending}><h3 ref={editing&&!review?heading:undefined} tabIndex={-1}>{data.family.name??'مش متاح'}</h3>{fromDraft?.reference&&<p className="invoice-note">المسودة دي رجعت للتعديل بعد الإصدار، والفاتورة هتصدر بنفس رقم الأصلية <bdi dir="ltr">{fromDraft.reference}</bdi>.</p>}<p className="invoice-note">أقصى خصم <bdi dir="ltr">{percent(p.cap_bps)}</bdi> (العادي <bdi dir="ltr">{percent(p.standard_cap_bps)}</bdi>، والمالك ليه حد تاني). سعر الاشتراك ممكن يكون فيه خصم سابق، فمتكررهوش.</p>
      {restoredAt&&!receipt&&!cancelled&&<div className="invoice-state" role="status">اتفتحت مسودة محفوظة على الجهاز ده من {formatInstant(restoredAt)}. راجعها كويس قبل ما تكمل. <button type="button" className="invoice-secondary" onClick={discardRestored}>تجاهلها وابدأ من جديد</button></div>}
      {drifted.length>0&&<div className="invoice-warn" role="alert">سعر {drifted.length===1?'بند':'بنود ('+drifted.length+')'} اتغير من وقت ما اتخزنت المسودة — القيمة المعروضة هي القديمة، راجعها قبل الإصدار.</div>}
      {message&&<div className="invoice-state" role="alert" tabIndex={-1} ref={alertRef}>{message}</div>}{unavailable&&<Unavailable/>}{mutation.uncertain&&!saved&&attempt.current&&!createConflict&&!unavailable&&<div className="invoice-state"><p>هيتبعت نفس الطلب بنفس المفتاح بس. متعدّلش البيانات ومتسيبش الشاشة قبل ما النتيجة ترجع.</p><button type="button" className="invoice-secondary" disabled={mutation.pending} onClick={()=>void persist(true)}>إعادة نفس محاولة الحفظ</button></div>}{mutation.uncertain&&saved&&<div className="invoice-state"><button type="button" className="invoice-secondary" onClick={read.reload}>مراجعة حالة المسودة من النظام</button><p className="invoice-note">مفيش حاجة هتتكتب تاني تلقائيًا.</p></div>}
      {editing&&!review?<fieldset disabled={locked}>
        {!saved&&<button type="button" className="invoice-secondary" onClick={()=>{dropLocalDraft(draftKey);back();}}>اختيار أسرة أخرى</button>}
        <div className="invoice-grid"><label>بداية الفترة<input type="date" dir="ltr" required value={period.start} disabled={!!saved} onChange={e=>{setDirty(true);setPeriod(old=>({...old,start:e.target.value}));}}/></label><label>نهاية الفترة (مش شاملة)<input type="date" dir="ltr" required value={period.end} disabled={!!saved} onChange={e=>{setDirty(true);setPeriod(old=>({...old,end:e.target.value}));}}/></label><label>تاريخ الاستحقاق<input type="date" dir="ltr" required value={due} onChange={e=>{setDirty(true);setDue(e.target.value);}}/></label></div>
        {data.limitReached&&<p className="invoice-warn">وصلنا لحد 200 اشتراك في القراءة. القائمة ممكن تكون ناقصة.</p>}
        {!data.subscriptions.some(eligible)&&<EmptyState message="مفيش اشتراكات داخلة في الفترة المحددة ضمن النتائج."/>}
        <div className="invoice-cards">{data.subscriptions.filter(s=>eligible(s)||Object.hasOwn(edits,s.id)).map(s=>{const line=edits[s.id];return <article className="invoice-line" key={s.id}><label className="invoice-choice"><input type="checkbox" aria-label={'اختيار اشتراك '+(s.childName??'طفل بدون اسم')+'، '+(s.packageName??'مش متاح')} checked={!!line} disabled={!s.currency||(!line&&!eligible(s))} onChange={()=>toggle(s)}/>{s.childName??'طفل بدون اسم'}</label><span className="invoice-note">{s.packageName??'مش متاح'} · العملة: {s.currency??'مش متاح'}</span>{!eligible(s)&&<p className="invoice-warn">البند برا الفترة. شيل اختياره.</p>}{line?<><label>قيمة البند ({s.currency})<input required aria-label={'قيمة البند ('+s.currency+')، '+(s.childName??'طفل بدون اسم')+'، '+(s.packageName??'مش متاح')} dir="ltr" inputMode="decimal" value={line.amount} placeholder="مش متاح" onChange={e=>change(s.id,{amount:e.target.value,source:'manual'})}/></label><span className="invoice-note">{line.amount?line.source==='subscription'?'من الاشتراك':'مُدخل يدويًا':'مش متاح'}</span><DiscountFields label="خصم البند" context={(s.childName??'طفل بدون اسم')+'، '+(s.packageName??'مش متاح')} mode={line.discountMode} value={line.discountValue} onMode={v=>change(s.id,{discountMode:v,discountValue:'0'})} onValue={v=>change(s.id,{discountValue:v})}/></>:<span className="invoice-note">قيمة البند: {s.agreedAmount===null?'مش متاح':decimalText(s.agreedAmount)+' '+(s.currency??'مش متاح')}</span>}<details><summary>معرّف الاشتراك</summary><bdi className="named-id invoice-id" dir="ltr" title={s.id}>{s.id}</bdi></details></article>;})}</div>
        {siblingOn&&<p className="invoice-note" data-sibling-note>خصم الأخوات من الإعدادات بيتحط تلقائي على البنود ({p.sibling!.mode==='percent'?percent(p.sibling!.bps):'مبلغ ثابت'}، {p.sibling!.scope==='additional'?'كل طفل بعد البند الأعلى سعرًا':'كل البنود'})، لما يكون للأسرة اشتراكين نشطين أو أكتر في الفترة. تقدر تعدّل خصم أي بند بإيدك.</p>}
        <DiscountFields label="الخصم الإضافي" mode={mode} value={discount} onMode={v=>{setDirty(true);setMode(v);setDiscount('0');}} onValue={v=>{setDirty(true);setDiscount(v);}}/>
        {saved&&<ReasonSelect value={reason} onChange={setReason}/>}<button type="button" className="primary-action" onClick={prepare}>معاينة الفاتورة</button>
      </fieldset>:editing&&review?<><h4 ref={heading} tabIndex={-1}>معاينة قبل حفظ المسودة</h4><InvoicePreview facts={review.facts} data={data} edits={edits}/><p className="invoice-warn">حفظ المسودة عملية كتابة، وليست إصدارًا للفاتورة. {saved?'هتتعمل نسخة بديلة من غير تعديل السجل القديم.':''}</p><div className="invoice-actions"><button type="button" className="primary-action" disabled={locked} onClick={()=>void persist()}>{saved?'حفظ تعديل المسودة':'حفظ كمسودة'}</button><button type="button" className="invoice-secondary" disabled={locked} onClick={()=>setReview(null)}>رجوع للتعديل</button></div></>:saved?<><h4 ref={heading} tabIndex={-1}>المسودة المحفوظة، مراجعة قبل الإصدار</h4>{read.resource.status==='error'?<ReadFailure code={read.resource.code} message={read.resource.message} retry={read.reload}/>:read.resource.status!=='ready'?<LoadingState/>:!matched||remote?.status!=='draft'?<div className="invoice-state" role="alert">بيانات المسودة أو حالتها مختلفة عن المعاينة. الإصدار موقوف. راجع السجل المحاسبي.</div>:<><InvoicePreview facts={remote} data={data} edits={edits}/><p className="invoice-warn">بعد تأكيد وإصدار الفاتورة مينفعش تتعدّل. التصحيح بقيد عكسي أو إشعار دائن حسب الحالة.</p>{confirmProblem&&<p className="invoice-warn" role="alert">{confirmProblem}</p>}<button type="button" className="primary-action" disabled={locked||!!confirmProblem} onClick={()=>void issue()}>تأكيد وإصدار</button><div className="invoice-actions"><button type="button" className="invoice-secondary" disabled={locked} onClick={()=>{setEditing(true);setReason('');setMessage(null);}}>تعديل المسودة</button></div></>}{remote?.status==='draft'&&<fieldset disabled={locked}><ReasonSelect value={reason} onChange={setReason}/><button type="button" className="invoice-secondary" disabled={!reason} onClick={()=>void cancel()}>تأكيد إلغاء المسودة</button></fieldset>}<details><summary>مرجع المسودة</summary><bdi className="named-id invoice-id" dir="ltr" title={saved.id}>{saved.id}</bdi></details></>:null}
    </section></div>
    <aside className="invoice-chatter-col">
      {chatterDraftId
        ? <Chatter me={me} entityType="invoice_draft" entityId={chatterDraftId} emptyHint="مفيش تعليقات أو ملاحظات على المسودة دي لسه." />
        : <p className="hint">سجل التغييرات والملاحظات بيفتح بعد ما المسودة تتحفظ.</p>}
    </aside>
  </div>;
}
