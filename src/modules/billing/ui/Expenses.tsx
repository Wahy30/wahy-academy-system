import './billing.css';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';
import { useRef,useState,type FormEvent,type ReactNode } from 'react';
import { useFinanceHeadingFocus } from './useFinanceHeadingFocus';
import type { Me } from '../../../web/api';
import { accessKey, permissionScope } from '../../../web/access';
import { EmptyState,ErrorState,LoadingState,PageHeader,StatusBadge } from '../../../web/components';
import { formatDate,todayInCairo } from '../../../web/format';
import { useResource,type Resource } from '../../../web/useResource';
import { useMutation } from '../../../web/useMutation';
import { CURRENCIES,type Currency } from '../../../contracts/types';
import { AddManualAdAccount, MetaSpend } from './MetaSpend';
import { Field,Money,Unavailable } from './parts';
import { UnsavedPrompt } from '../../../web/unsaved-prompt';
import { parseMinor } from './money';
import { expenseGrant,adGrant,payees,descriptions,cancelReasons,adReasons,optionLabel,validDay,parseSpendMinor,minorInput,categories,accounts,drafts,readExpense,createExpenseWriter,load,validFacts,type Loaded,type Category,type Account,type ExpenseFacts,type ExpenseView,type ExpenseAck,type Intent,type ManualSpend } from './expense-client';
type Tab='expense'|'ad';
type ExpenseInput={category:string;payee:string;description:string;currency:Currency|'';amount:string;date:string;receipt:boolean};
type AdInput={account:string;day:string;amount:string;kind:'base'|'adjustment';reason:string};
const initialExpense=():ExpenseInput=>({category:'',payee:'',description:'',currency:'',amount:'',date:todayInCairo(),receipt:false});
const initialAd=():AdInput=>({account:'',day:todayInCairo(),amount:'',kind:'base',reason:''});
const states={draft:'مسودة محفوظة',confirmed:'مصروف مؤكد',cancelled:'مسودة ملغاة',voided:'مصروف معكوس'};
const payments={paid:'مدفوع',partial:'مدفوع جزئيًا',unpaid:'مش مدفوع',not_payable:'مش مستحق للسداد'};
const intentTitle={create:'تأكيد حفظ مسودة المصروف',revise:'تأكيد تعديل المسودة',confirm:'تأكيد ترحيل المصروف',cancel:'تأكيد إلغاء المسودة',ad:'تأكيد تسجيل الصرف الإعلاني'};
const catLabel=(list:Category[],key:string)=>list.find(c=>c.code===key)?.label??'مش متاح';
const expenseInput=(r:ExpenseView):ExpenseInput=>({category:r.category_code,payee:r.payee_label,description:r.description,currency:r.currency,amount:minorInput(r.amount),date:r.expense_date,receipt:r.receipt_ref!==null});
function Options({items}:{items:Record<string,string>}){return <><option value="">اختار</option>{Object.entries(items).map(([k,v])=><option key={k} value={k}>{v}</option>)}</>;}
function UnavailablePanel({message,retry}:{message:string;retry?:()=>void}){return <div className="expense-state" role="alert"><Unavailable>{message}</Unavailable>{retry&&<button type="button" className="billing-secondary" onClick={retry}>إعادة التحقق</button>}</div>;}
function ResourceView<T>({resource,reload,children}:{resource:Resource<Loaded<T>>;reload:()=>void;children:(v:T)=>ReactNode}){
 if(resource.status==='error')return <ErrorState message={resource.message} retry={reload}/>;
 if(resource.status!=='ready')return <LoadingState/>;
 const data=resource.data;
 return data.kind==='ready'?<>{children(data.value)}</>:data.kind==='unavailable'?<UnavailablePanel message={data.message} retry={reload}/>:<ErrorState message={data.message} retry={reload}/>;
}
function FieldValues({items}:{items:readonly [string,ReactNode][]}){return <dl className="expense-values">{items.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;}
function Facts({facts,label}:{facts:ExpenseFacts|ExpenseView;label:string}){return <FieldValues items={[[ 'التصنيف',label],['الجهة المستفيدة',optionLabel(payees,facts.payee_label)],['الوصف',optionLabel(descriptions,facts.description)],['تاريخ المصروف (القاهرة)',formatDate(facts.expense_date)],['مرجع إيصال داخلي',facts.receipt_ref?'مطلوب / محفوظ':'مش مضاف']]}/>;}
export function Expenses({me}:{me:Me}){
 if(!expenseGrant(me)&&!adGrant(me))return <UnavailablePanel message="القسم مش متاح لحسابك."/>;
 return <Screen key={me.user.id+accessKey(me)} me={me}/>;
}
function Screen({me}:{me:Me}){
 const [tab,setTab]=useState<Tab>(expenseGrant(me)?'expense':'ad'),[input,setInput]=useState(initialExpense),[ad,setAd]=useState(initialAd),[record,setRecord]=useState<(ExpenseAck&{terminal:boolean})|null>(null),[editing,setEditing]=useState(true),[cancelReason,setCancelReason]=useState(''),[review,setReview]=useState<Intent|null>(null),[adReceipt,setAdReceipt]=useState<{spend:ManualSpend;entry_id:string;label:string}|null>(null),[feedback,setFeedback]=useState<{unavailable:boolean;message:string}|null>(null),[retryChecked,setRetryChecked]=useState(false),[badField,setBadField]=useState<string|null>(null),[reconcile,setReconcile]=useState(false),[pendingTab,setPendingTab]=useState<Tab|null>(null),[base,setBase]=useState<ExpenseInput>(initialExpense);
 const [write]=useState(()=>createExpenseWriter(me));
 const mutation=useMutation(),reviewRef=useRef<Intent|null>(null),uncertainRef=useRef(false);
 const catalog=useResource(tab==='expense'&&expenseGrant(me)?'expense-catalog':null,s=>load(()=>categories(me,s)));
 const [draftsRev,setDraftsRev]=useState(0);
 const draftList=useResource(tab==='expense'&&expenseGrant(me)&&!record&&!review?'expense-drafts:'+draftsRev:null,s=>load(()=>drafts(me,s)));
 const adCatalog=useResource(tab==='ad'&&adGrant(me)?'ad-catalog':null,s=>load(()=>accounts(me,s)));
 const stored=useResource(tab==='expense'&&record?JSON.stringify([record.expense_id,record.version]):null,s=>load(async()=>{if(!record)throw Error('missing record');const x=await readExpense(me,record.expense_id,record.version,s);if(record.terminal&&x.status==='draft')throw Error('unexpected draft');return x;}));
 const cats=catalog.resource.status==='ready'&&catalog.resource.data.kind==='ready'?catalog.resource.data.value:[],adAccounts=adCatalog.resource.status==='ready'&&adCatalog.resource.data.kind==='ready'?adCatalog.resource.data.value:[];
 const row=stored.resource.status==='ready'&&stored.resource.data.kind==='ready'?stored.resource.data.value:null,chosen=adAccounts.find(a=>a.id===ad.account),busy=mutation.pending||mutation.uncertain||reconcile;
 const stage=review?'review':tab==='ad'?adReceipt?'ad-result':'ad-form':record&&!row?'expense-loading':editing&&(!record||row?.status==='draft'&&!record.terminal)?'expense-form':'expense-record';
 const heading=useFinanceHeadingFocus(stage);
 function start(i:Intent){if(reviewRef.current||busy)return;setFeedback(null);setRetryChecked(false);reviewRef.current=i;setReview(i);}
 function clearReview(){if(busy)return;reviewRef.current=null;setReview(null);setFeedback(null);}
 // B8-14: التنقل حر. فورم جديد متغيّر بيسأل قبل ما يسيب، وغير المتغيّر بينتقل علطول. المراجعة المفتوحة لسه بتقفل التابات (زرار «رجوع» بيقفلها).
 const expenseDirty=tab==='expense'&&!adReceipt&&JSON.stringify(input)!==JSON.stringify(base),adDirty=tab==='ad'&&!adReceipt&&JSON.stringify(ad)!==JSON.stringify(initialAd()),dirty=expenseDirty||adDirty;
 function switchTab(next:Tab){if(busy||reviewRef.current||next===tab)return;if(dirty){setPendingTab(next);return;}setTab(next);setFeedback(null);}
 function leaveTo(next:Tab){setPendingTab(null);setBase(initialExpense());setInput(initialExpense());setAd(initialAd());setTab(next);setFeedback(null);}
 function buildExpenseIntent():Intent|null{setFeedback(null);const n=parseMinor(input.amount);
  // QA 5 ديسمبر (بند 82): رسالة واحدة لأربع احتمالات = المستخدم مش عارف الغلط فين. كل حقل له رسالته وعلامته.
  const problem:[string,string]|null=
    !cats.some(c=>c.code===input.category)?['category','اختار تصنيف المصروف من القايمة.']
    :!input.currency?['currency','اختار العملة (جنيه أو دولار).']
    :n===null||n<=0?['amount','المبلغ لازم يكون رقم أكبر من صفر. صحّح خانة المبلغ.']
    :!input.date?['date','اكتب تاريخ المصروف.']
    :!validDay(input.date)?['date','التاريخ لازم يكون يوم موجود في التقويم، ومش في المستقبل.']
    :null;
  if(problem){setBadField(problem[0]);setFeedback({unavailable:false,message:problem[1]});return null;}
  setBadField(null);
  // الفحص فوق خلص؛ السطرين دول بيثبتوا النوع لمترجم TypeScript بس.
  if(!input.currency||n===null)return null;
  const facts:ExpenseFacts={category_code:input.category,payee_label:input.payee,description:input.description,currency:input.currency,amount:n,expense_date:input.date,receipt_ref:input.receipt?'internal_receipt':null};
  if(!validFacts(facts)||record&&(!row||row.status!=='draft'||record.terminal)){setFeedback({unavailable:false,message:'راجع بيانات المسودة وحالتها الحالية.'});return null;}
  try{return record&&row?{kind:'revise',facts,id:row.expense_id,version:row.version}:{kind:'create',facts,key:crypto.randomUUID()};}catch{setFeedback({unavailable:false,message:'معرفتش أعمل معرّف آمن للعملية.'});return null;}
 }
 function prepareExpense(e:FormEvent){e.preventDefault();if(busy||reviewRef.current)return;const i=buildExpenseIntent();if(i)start(i);}
 // «حفظ وانتقال» لفورم المصروف: حفظ مسودة فقط (من غير ترحيل)، وبعدها الانتقال. لو الخانات ناقصة بنفضل هنا والرسالة ظاهرة.
 async function saveAndLeave(next:Tab){if(busy||reviewRef.current)return;const i=buildExpenseIntent();if(!i){setPendingTab(null);return;}reviewRef.current=i;setReview(i);const ok=await send();if(ok)leaveTo(next);else setPendingTab(null);}
 function prepareAd(e:FormEvent){e.preventDefault();if(busy||reviewRef.current)return;setFeedback(null);const n=parseSpendMinor(ad.amount,ad.kind);
  if(!chosen||!validDay(ad.day)||n===null||ad.kind==='base'&&chosen.sync_start_date!==null&&ad.day>=chosen.sync_start_date||ad.kind==='adjustment'&&!Object.hasOwn(adReasons,ad.reason)){setFeedback({unavailable:false,message:'راجع الحساب واليوم والمبلغ ونوع السجل. بعد بدء المزامنة مينفعش سجل أساسي يدوي. التسوية محتاجة سبب ومبلغ مش صفر.'});return;}
  try{start({kind:'ad',spend:{account_id:chosen.id,day:ad.day,campaign_key:'account',currency:chosen.currency,amount:n,kind:ad.kind,reason_code:ad.kind==='base'?null:ad.reason,idempotency_key:crypto.randomUUID()}});}catch{setFeedback({unavailable:false,message:'معرفتش أعمل معرّف آمن للعملية.'});}
 }
 async function send():Promise<boolean>{
  const i=reviewRef.current;if(!i||mutation.pending||reconcile||feedback?.unavailable&&!mutation.uncertain)return false;
  if(i.kind==='ad'?!adGrant(me):!expenseGrant(me)){setFeedback({unavailable:true,message:'الإجراء مش متاح لحسابك.'});return false;}
  if(mutation.uncertain){if(!retryChecked)return false;mutation.resetAfterReview();}
  setRetryChecked(false);setFeedback(null);
  const result=await mutation.run(s=>write(me,i,s));
  if(result.status==='success'){
   uncertainRef.current=false;reviewRef.current=null;setReview(null);
   if(result.data.kind==='expense'){setRecord({...result.data.ack,terminal:result.data.terminal});setBase(input);setEditing(false);setCancelReason('');stored.reload();}
   else if(i.kind==='ad')setAdReceipt({spend:i.spend,entry_id:result.data.entry_id,label:adAccounts.find(a=>a.id===i.spend.account_id)?.label??'مش متاح'});
   return true;
  }else if(result.status==='uncertain'){uncertainRef.current=true;setFeedback({unavailable:true,message:'نتيجة العملية مش مؤكدة أو الاتصال مش متاح. راجع السجل قبل ما تعيد نفس الطلب، ومتعملش طلب تاني.'});}
  else if(result.status==='error'){
   if(uncertainRef.current){setReconcile(true);setFeedback({unavailable:true,message:'نتيجة المحاولة السابقة لسه مش مؤكدة. راجع السجل مع الإدارة قبل أي عملية جديدة.'});return false;}
   setFeedback({unavailable:result.code==='forbidden'||result.code==='not_found'||result.code==='csrf',message:result.message});
   if(result.code==='conflict'&&record)stored.reload();
  }
  return false;
 }
 function newExpense(){if(busy||reviewRef.current)return;setDraftsRev(n=>n+1);setRecord(null);setBase(initialExpense());setInput(initialExpense());setEditing(true);setFeedback(null);}
 const showFeedback=feedback&&(feedback.unavailable?<UnavailablePanel message={feedback.message}/>:<ErrorState message={feedback.message}/>);
 const editable=expenseGrant(me)&&(!record||row?.status==='draft'&&!record.terminal);
 function renderReview(i:Intent){
  const isAd=i.kind==='ad',f=i.kind==='create'||i.kind==='revise'?i.facts:i.kind==='ad'?null:i.row,spend=i.kind==='ad'?i.spend:null;
  const amount=spend?.amount??f?.amount,currency=spend?.currency??f?.currency;
  return <section className="billing-panel expense-review" aria-label="مراجعة العملية" aria-busy={mutation.pending}><h3 tabIndex={-1} ref={heading}>{intentTitle[i.kind]}</h3><p className="hint">راجع القيمة والعملة والبيانات قبل إرسال الطلب.</p><div className="expense-total"><span>المبلغ بالعملة المختارة</span><Money amount={amount} currency={currency}/></div>
   {f&&<Facts facts={f} label={catLabel(cats,f.category_code)}/>}
   {spend&&<FieldValues items={[[ 'الحساب',adAccounts.find(a=>a.id===spend.account_id)?.label??'مش متاح'],['اليوم (القاهرة)',formatDate(spend.day)],['نوع السجل',spend.kind==='base'?'إجمالي أساسي':'تسوية'],['السبب',spend.reason_code?optionLabel(adReasons,spend.reason_code):'مش مطلوب']]}/>}
   {i.kind==='cancel'&&<p>سبب الإلغاء: {optionLabel(cancelReasons,i.reason)}</p>}
   <p className="billing-notice">{isAd?'تسجيل سجل صرف بس. الترحيل لدفتر الأستاذ مش داخل في العملية دي.':i.kind==='confirm'?'هيتسجل المصروف مقابل التزام مستحق ومش هيتسدد نقدي. بعد التأكيد مينفعش يتعدل.':i.kind==='cancel'?'إلغاء المسودة فقط، دون ترحيل.':'حفظ مسودة فقط، دون ترحيل أو سداد.'}</p>
   {showFeedback}{mutation.uncertain&&!reconcile&&<label className="billing-check"><input type="checkbox" checked={retryChecked} onChange={e=>setRetryChecked(e.target.checked)}/>راجعت السجل وعايز أعيد نفس الطلب بنفس البيانات والمعرّف</label>}
   {reconcile&&record&&<button type="button" className="billing-secondary" onClick={stored.reload}>إعادة قراءة السجل</button>}
   <div className="screen-actions"><button type="button" className="primary-action" disabled={mutation.pending||reconcile||mutation.uncertain&&!retryChecked||!!feedback?.unavailable&&!mutation.uncertain} onClick={()=>void send()}>{mutation.pending?'جاري الإرسال…':mutation.uncertain?'إعادة نفس الطلب':i.kind==='confirm'?'تأكيد الترحيل':i.kind==='cancel'?'تأكيد الإلغاء':isAd?'تأكيد تسجيل الصرف':'حفظ المسودة'}</button><button type="button" className="billing-secondary" disabled={busy} onClick={clearReview}>رجوع</button></div>
  </section>;
 }
 return <section className="billing-screen expense-screen" dir="rtl"><PageHeader title="المصروفات والصرف الإعلاني"><p className="billing-intro">تسجيل المصروفات ومراجعتها، والصرف الإعلاني لكل حساب وعملة. تسجيل السداد مش من الشاشة دي.</p></PageHeader>
 <nav className="billing-tabs" aria-label="أقسام المصروفات"><button type="button" aria-pressed={tab==='expense'} disabled={busy||!!review} onClick={()=>switchTab('expense')}>المصروفات العامة</button><button type="button" aria-pressed={tab==='ad'} disabled={busy||!!review} onClick={()=>switchTab('ad')}>الصرف الإعلاني</button></nav>
 {pendingTab&&!review&&<UnsavedPrompt busy={busy} canSave={expenseDirty&&expenseGrant(me)} saveNote="تسجيل الصرف الإعلاني محتاج مراجعة قبل الحفظ، فمفيش حفظ مباشر من هنا." onSave={()=>void saveAndLeave(pendingTab)} onDiscard={()=>leaveTo(pendingTab)} onStay={()=>setPendingTab(null)}/>}
 {tab==='ad'&&!review&&adGrant(me)&&permissionScope(me,'settings.manage')==='all'&&<MetaSpend/>}
 {review?renderReview(review):tab==='expense'?(!expenseGrant(me)?<UnavailablePanel message="إدارة المصروفات مش متاحة لحسابك."/>:<>
  {!record&&(()=>{const r=draftList.resource;if(r.status!=='ready'&&r.status!=='error')return null;if(r.status==='error'||r.data.kind!=='ready')return <p className="expense-drafts-note" role="status">معرفتش أحمّل المسودات المحفوظة. <button type="button" className="billing-secondary" onClick={draftList.reload}>إعادة المحاولة</button></p>;const d=r.data.value;return d.rows.length===0?null:<section className="billing-panel expense-drafts" aria-label="المسودات المحفوظة"><header className="billing-panel-heading"><h3>المسودات المحفوظة</h3><p>{d.truncated?'أحدث 100 مسودة. افتح مسودة لمراجعتها أو تأكيدها.':'افتح مسودة لمراجعتها أو تأكيدها.'}</p></header><ul className="expense-draft-list">{d.rows.map(r=><li key={r.expense_id}><span>{formatDate(r.expense_date)}</span><span>{optionLabel(payees,r.payee_label)}</span><Money amount={r.amount} currency={r.currency}/><button type="button" className="billing-secondary" disabled={busy} onClick={()=>{setInput(initialExpense());setRecord({expense_id:r.expense_id,version:r.version,terminal:false});setEditing(false);setFeedback(null);}}>فتح</button></li>)}</ul></section>;})()}
  {record&&<ResourceView resource={stored.resource} reload={stored.reload}>{r=><article className="billing-panel expense-record"><header className="billing-panel-heading"><h3 ref={stage==='expense-record'?heading:undefined} tabIndex={-1}>{states[r.status]}</h3><p>الحالة والمبالغ من السجل.</p></header><div className="expense-total"><span>قيمة المصروف</span><Money amount={r.amount} currency={r.currency}/></div><Facts facts={r} label={catLabel(cats,r.category_code)}/><FieldValues items={[[ 'حالة السداد',r.payment_status?payments[r.payment_status]:'مش متاح'],['المبلغ المسدد',<Money amount={r.paid_amount} currency={r.currency}/>],['المتبقي',<Money amount={r.outstanding} currency={r.currency}/>],['تاريخ الترحيل',r.posting_date?formatDate(r.posting_date):'مش متاح']]}/>
   {r.status==='draft'&&!record.terminal&&!editing?<ResourceView resource={catalog.resource} reload={catalog.reload}>{list=><div className="expense-draft-actions"><div className="screen-actions"><button type="button" className="primary-action" disabled={busy||!list.some(c=>c.code===r.category_code)||!validDay(r.expense_date)} onClick={()=>start({kind:'confirm',row:r})}>مراجعة ترحيل المصروف</button><button type="button" className="billing-secondary" disabled={busy} onClick={()=>{const next=expenseInput(r);setBase(next);setInput(next);setEditing(true);setFeedback(null);}}>تعديل المسودة</button></div><div className="expense-cancel"><label>سبب إلغاء المسودة<select required value={cancelReason} onChange={e=>setCancelReason(e.target.value)}><Options items={cancelReasons}/></select></label><button type="button" className="billing-secondary" disabled={busy||!Object.hasOwn(cancelReasons,cancelReason)} onClick={()=>start({kind:'cancel',row:r,reason:cancelReason})} {...reasonAttrs(Object.hasOwn(cancelReasons,cancelReason)?null:'اختار سبب الإلغاء.','cancel-reason')}>مراجعة الإلغاء</button>{!Object.hasOwn(cancelReasons,cancelReason)&&<DisabledReason id="cancel-reason">اختار سبب الإلغاء.</DisabledReason>}</div></div>}</ResourceView>:r.status!=='draft'?<><p className="hint">السجل مينفعش يتعدل. التصحيح بيتم بعكس مستقل لو مسموح.</p><button type="button" className="billing-secondary" onClick={newExpense}>مصروف جديد</button></>:null}
   </article>}</ResourceView>}
  {editing&&editable&&<section className="billing-panel billing-form"><header className="billing-panel-heading"><h3 ref={stage==='expense-form'?heading:undefined} tabIndex={-1}>{record?'تعديل بيانات المسودة':'تسجيل مصروف جديد'}</h3><p>البيانات تبقى محلية لحد تأكيد حفظ المسودة. متكتبش بيانات شخصية.</p></header><ResourceView resource={catalog.resource} reload={catalog.reload}>{list=>list.length?<form noValidate onSubmit={prepareExpense} autoComplete="off"><fieldset disabled={busy}><legend>بيانات المصروف</legend><div className="billing-fields">
   <Field label="تصنيف المصروف" invalid={badField==='category'}><select required value={input.category} onChange={e=>setInput(v=>({...v,category:e.target.value}))}><option value="">اختار</option>{list.map(c=><option value={c.code} key={c.code}>{c.number?c.number+' '+c.label:c.label}</option>)}</select></Field>
   <label>الجهة المستفيدة<select required value={input.payee} onChange={e=>setInput(v=>({...v,payee:e.target.value}))}><Options items={payees}/></select></label>
   <Field label="العملة" invalid={badField==='currency'}><select required value={input.currency} onChange={e=>setInput(v=>({...v,currency:e.target.value as Currency|''}))}><option value="">اختار العملة</option>{CURRENCIES.map(c=><option key={c}>{c}</option>)}</select></Field>
   <Field label="المبلغ" invalid={badField==='amount'}><input required inputMode="decimal" dir="ltr" value={input.amount} onChange={e=>setInput(v=>({...v,amount:e.target.value}))}/></Field>
   <Field label="تاريخ المصروف (القاهرة)" invalid={badField==='date'}><input required type="date" dir="ltr" max={todayInCairo()} value={input.date} onChange={e=>setInput(v=>({...v,date:e.target.value}))}/></Field>
   <label>وصف المصروف<select required value={input.description} onChange={e=>setInput(v=>({...v,description:e.target.value}))}><Options items={descriptions}/></select></label>
   <label className="billing-check billing-full"><input type="checkbox" checked={input.receipt} onChange={e=>setInput(v=>({...v,receipt:e.target.checked}))}/>مرجع إيصال داخلي (اختياري)</label>
   </div></fieldset>{showFeedback}<div className="billing-form-footer"><Money amount={parseMinor(input.amount)} currency={input.currency}/><div className="screen-actions"><button type="submit" className="primary-action" disabled={busy}>مراجعة المصروف</button>{record&&<button type="button" className="billing-secondary" onClick={()=>{setEditing(false);setFeedback(null);}}>إلغاء التعديل المحلي</button>}</div></div></form>:<EmptyState message="مفيش تصنيفات مصروفات نشطة متاحة من النظام."/>}</ResourceView></section>}
 </>):(!adGrant(me)?<UnavailablePanel message="إدخال الصرف الإعلاني مش متاح لحسابك وفق الصلاحيات الحالية."/>:adReceipt?<article className="billing-panel expense-record"><h3 ref={heading} tabIndex={-1} role="status">اتسجل سجل الصرف الإعلاني</h3><div className="expense-total"><Money amount={adReceipt.spend.amount} currency={adReceipt.spend.currency}/></div><FieldValues items={[[ 'الحساب',adReceipt.label],['اليوم',formatDate(adReceipt.spend.day)],['الترحيل للدفتر','مش متاح']]}/><p>ده إقرار بتسجيل السجل بس، مش تأكيد للترحيل أو السداد.</p><button type="button" className="billing-secondary" onClick={()=>{setAdReceipt(null);setAd(initialAd());}}>سجل صرف جديد</button></article>:<section className="billing-panel billing-form"><header className="billing-panel-heading"><h3 ref={heading} tabIndex={-1}>إدخال الصرف الإعلاني اليدوي</h3><p>سجّل إجمالي الصرف اليومي بالجنيه المصري.</p></header><AddManualAdAccount reload={adCatalog.reload} onAdded={id=>{setAd(value=>({...value,account:id}));adCatalog.reload();}}/><ResourceView resource={adCatalog.resource} reload={adCatalog.reload}>{list=>list.length?<form noValidate onSubmit={prepareAd}><fieldset disabled={busy}><legend>بيانات الصرف</legend><div className="billing-fields">
  <label>الحساب الإعلاني<select required value={ad.account} onChange={e=>setAd(v=>({...v,account:e.target.value}))}><option value="">اختار الحساب</option>{list.map(a=><option value={a.id} key={a.id}>{a.label} · {a.currency}</option>)}</select></label><label>العملة<input readOnly dir="auto" value={chosen?.currency??'مش متاح'}/></label>
  <label>اليوم (القاهرة)<input required type="date" dir="ltr" max={todayInCairo()} value={ad.day} onChange={e=>setAd(v=>({...v,day:e.target.value}))}/></label><label>نوع السجل<select required value={ad.kind} onChange={e=>setAd(v=>({...v,kind:e.target.value as AdInput['kind'],reason:''}))}><option value="base">إجمالي أساسي</option><option value="adjustment">تسوية</option></select></label>
  <label>المبلغ<input required dir="ltr" inputMode="decimal" value={ad.amount} onChange={e=>setAd(v=>({...v,amount:e.target.value}))}/></label>{ad.kind==='adjustment'&&<label>سبب التسوية<select required value={ad.reason} onChange={e=>setAd(v=>({...v,reason:e.target.value}))}><Options items={adReasons}/></select></label>}
  </div><p className="hint">التسوية تعديل موجب أو سالب مش صفري لسجل أساسي موجود. المبلغ الأساسي ممكن يكون صفر فعلًا.</p></fieldset>{showFeedback}<div className="billing-form-footer"><Money amount={parseSpendMinor(ad.amount,ad.kind)} currency={chosen?.currency}/><button type="submit" className="primary-action" disabled={busy}>مراجعة الصرف</button></div></form>:<EmptyState message="أضف الحساب المصري عشان تبدأ تسجيل الصرف."/>}</ResourceView></section>)}
 </section>;
}
