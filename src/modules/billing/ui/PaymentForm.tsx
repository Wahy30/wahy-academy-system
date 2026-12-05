import { useRef, useState, type FormEvent } from 'react';
import type { Me } from '../../../web/api';
import { CairoDateField, ConfirmDialog, ErrorState } from '../../../web/components';
import { cairoDateToUtc, todayInCairo } from '../../../web/format';
import { DisabledReason, reasonAttrs } from '../../../web/disabled-reason';
/** B8-04: سبب تعطيل حذف التخصيص الوحيد. */
const ALLOC_MIN_REASON='لازم تفضل جهة واحدة على الأقل للدفعة. ضيف تخصيص تاني لو عايز تحذف ده.';
import { useResource } from '../../../web/useResource';
import { useMutation } from '../../../web/useMutation';
import { listFamilies, inFamilyScope, type FamilySummary } from '../../families/ui/client';
import { CURRENCIES, type Currency } from '../../../contracts/types';
import { DUPLICATE_WARNING, billingGaps, canRecord, canRequest, cashAccounts, invoices, record, submitRequest, validId, type Draft, type Invoice, type Mode, type Receipt, type RequestAck } from './client';
import { moneyText, parseMinor, splitMatches } from './money';
import { AllocationList, Badge, Money, Pager, Result, Unavailable, UnavailableInline, noInvoiceReference } from './parts';
type Line={id:string;invoice:string;amount:string};
type Props={me:Me;mode:Mode;fixedFamily?:Pick<FamilySummary,'id'|'parent_name'>;initialInvoice?:Invoice;onSaved?:()=>void;onClose?:()=>void};
export function PaymentForm(props:Props){
  if(props.mode==='record'?!canRecord(props.me):!canRequest(props.me))return <ErrorState message="الإجراء مش متاح لحسابك."/>;
  if(!canRecord(props.me)&&!props.fixedFamily)return <ErrorState message="اختار الأسرة من بطاقة الأسرة الخاص بيها."/>;
  return <Form {...props}/>;
}
function Form({me,mode,fixedFamily,initialInvoice,onSaved,onClose}:Props){
  const privileged=canRecord(me),[family,setFamily]=useState(fixedFamily?.id??initialInvoice?.family_id??''),[pickedName,setFamilyName]=useState(fixedFamily?.parent_name??''),[currency,setCurrency]=useState<Currency|''>(initialInvoice?.currency??''),[amount,setAmount]=useState(''),[date,setDate]=useState(()=>todayInCairo()),[lines,setLines]=useState<Line[]>([{id:'0',invoice:initialInvoice?.id??'',amount:''}]);
  const [familyCursors,setFamilyCursors]=useState<string[]>([]),[invoiceCursors,setInvoiceCursors]=useState<string[]>([]),[review,setReview]=useState<Draft|null>(null),[receipt,setReceipt]=useState<Receipt|RequestAck|null>(null),[error,setError]=useState(''),[retryReviewed,setRetryReviewed]=useState(false),[duplicate,setDuplicate]=useState<Draft|null>(null),[separate,setSeparate]=useState(false);
  const sequence=useRef(1),attempt=useRef<Draft|null>(null),mutation=useMutation(),busy=mutation.pending||mutation.uncertain||!!review||!!receipt;
  const [accountId,setAccountId]=useState(''),accounts=useResource(mode==='record'&&privileged?'cash-accounts':null,s=>cashAccounts(s));
  const families=useResource(privileged&&!fixedFamily?JSON.stringify(familyCursors):null,s=>listFamilies(me,{stage:'',phone:'',cursor:familyCursors.at(-1)},s));
  const choices=useResource(privileged&&validId(family)?JSON.stringify([family,invoiceCursors]):null,s=>invoices(me,s,invoiceCursors.at(-1),family));
  const selectable=choices.resource.status==='ready'?choices.resource.data.rows.filter(i=>i.currency===currency&&(i.status==='open'||i.status==='partial')):[];
  const salesChoices=!privileged&&currency?billingGaps.salesInvoiceChoices(family,currency):null;
  // QA المرحلة 2 (5 ديسمبر): اسم الأسرة والفاتورة كانوا «غير متاح» في المراجعة لما الشاشة تتفتح من فاتورة،
  // لأن الاسم كان بيتسجل من تغيير القايمة بس. الاسم بيتقرأ دلوقتي من القوايم المحمّلة نفسها.
  const familyName=pickedName
    ||(families.resource.status==='ready'?families.resource.data.families.find(f=>f.id===family)?.parent_name??'':'')
    ||(initialInvoice&&initialInvoice.family_id===family?initialInvoice.family_name??'':'');
  const invoiceRef=(invoiceId:string):string|null=>{
    const hit=selectable.find(a=>a.id===invoiceId)??(choices.resource.status==='ready'?choices.resource.data.rows.find(a=>a.id===invoiceId):undefined);
    const label=hit?(hit as {reference?:string|null}).reference??null:null;
    return label??(initialInvoice?.id===invoiceId?initialInvoice.reference??null:null);
  };
  function resetLines(){setLines([{id:String(sequence.current++),invoice:'',amount:''}]);setInvoiceCursors([]);}
  function changeLine(id:string,patch:Partial<Line>){setLines(old=>old.map(l=>l.id===id?{...l,...patch}:l));}
  function prepare(e:FormEvent){e.preventDefault();if(busy)return;setError('');setDuplicate(null);
    const total=parseMinor(amount),paidAt=cairoDateToUtc(date),allocations=lines.map(l=>({invoice_id:l.invoice.trim(),amount:parseMinor(l.amount)??0,...(invoiceRef(l.invoice.trim())?{invoice_reference:invoiceRef(l.invoice.trim())}:{})}));
    if(!validId(family)||!currency||total===null||!paidAt||allocations.some(a=>!validId(a.invoice_id))||!splitMatches(total,allocations)){setError('راجع الأسرة والعملة والتاريخ والمبالغ. مجموع التخصيصات لازم يساوي مبلغ الدفعة.');return;}
    // QA المرحلة 2 (5 ديسمبر): تخصيص أكبر من المتبقي كان بيرجع رسالة حالة عامة. الرسالة بقت تقول المتبقي بالرقم.
    const rows=choices.resource.status==='ready'?choices.resource.data.rows:[];
    for(const a of allocations){
      const row=rows.find(r=>r.id===a.invoice_id);
      if(!row||typeof row.total!=='number')continue;
      const left=row.total-(row.allocated??0);
      if(a.amount>left){setError(`المبلغ المخصص أكبر من المتبقي على الفاتورة ${row.reference??''} — المتبقي ${moneyText(left,currency)}.`.replace('  ',' '));return;}
    }
    const facts={family_id:family,amount:total,currency,paid_at:paidAt,allocations,...(mode==='record'&&accountId?{account_id:accountId}:{})};
    try{const previous=attempt.current;const same=previous&&JSON.stringify({...previous,idempotency_key:undefined})===JSON.stringify(facts);const draft:Draft={...facts,idempotency_key:same&&previous?previous.idempotency_key:crypto.randomUUID()};setReview(draft);}
    catch{setError('تعذر إنشاء معرّف آمن للعملية. استخدم اتصالًا آمنًا وحاول تاني.');}
  }
  async function send(draft:Draft){
    if(mutation.pending)return;
    if(mutation.uncertain){if(!retryReviewed||attempt.current!==draft)return;mutation.resetAfterReview();}
    attempt.current=draft;setError('');setRetryReviewed(false);setDuplicate(null);
    // P0 (QA 5 ديسمبر): `invoice_reference` بيتبني للعرض في المراجعة بس — ممنوع يتبعت للسيرفر، الـschema بيرفض الحقول الزيادة (400).
    const payload:Draft={...draft,allocations:draft.allocations.map(a=>({invoice_id:a.invoice_id,amount:a.amount}))};
    const result=await mutation.run<Receipt|RequestAck>(s=>mode==='record'?record(me,payload,s):submitRequest(me,payload,s));
    if(result.status==='success'){setReview(null);setReceipt(result.data);onSaved?.();}
    if(result.status==='error'){setReview(null);if(mode==='record'&&result.code==='conflict'&&result.message===DUPLICATE_WARNING&&!draft.duplicate_ack){setDuplicate(draft);setSeparate(false);return;}setError(result.message);if(result.code==='conflict')choices.reload();}
    if(result.status==='uncertain'){setReview(null);setError(result.message);}
  }
  if(receipt)return <section className="billing-panel billing-receipt" role="status"><h3>{'payment_id' in receipt?(receipt.reference?<>إيصال دفع <bdi className="billing-id" dir="ltr">{receipt.reference}</bdi></>:'تم تسجيل الدفعة'):'تم استلام طلب التسجيل'}</h3>{'payment_id' in receipt?<><Money amount={receipt.amount} currency={receipt.currency}/><p>رقم الدفعة: {receipt.reference?<bdi className="billing-id" dir="ltr">{receipt.reference}</bdi>:<UnavailableInline/>}</p><AllocationList items={receipt.allocations} currency={receipt.currency} label="الفواتير اللي اتوزّعت عليها الدفعة"/></>:<><Badge status={receipt.status}/><p>مرجع الطلب: <bdi className="named-id billing-id" title={receipt.request_id}>{receipt.request_id}</bdi></p><p>الطلب المعلق مش دفعة مؤكدة ولا إيراد.</p></>}{onClose&&<button type="button" className="billing-secondary" onClick={onClose}>رجوع</button>}</section>;
  return <section className="billing-panel billing-form"><header className="screen-heading"><div><h3>{mode==='record'?'تسجيل دفعة':'طلب تسجيل دفعة'}</h3><p className="hint">{mode==='record'?'تسجيل مبلغ تم استلامه بالفعل، بدون تحصيل إلكتروني.':'الطلب بيتراجع بواسطة مسؤول تاني قبل تسجيله كدفعة.'}</p></div>{onClose&&<button type="button" className="billing-secondary" disabled={busy} onClick={onClose}>رجوع</button>}</header>
    {error&&!mutation.uncertain&&<ErrorState message={error}/>}
    {duplicate&&!mutation.uncertain&&<div className="billing-gap" role="alert"><p>{DUPLICATE_WARNING}</p><label className="billing-check"><input type="checkbox" checked={separate} onChange={e=>setSeparate(e.target.checked)}/>اتأكدت إن دي دفعة منفصلة ومش نفس الدفعة متسجلة مرتين</label><div className="screen-actions"><button type="button" className="primary-action" disabled={!separate||mutation.pending} onClick={()=>void send({...duplicate,duplicate_ack:true})}>سجّلها كدفعة منفصلة</button><button type="button" className="billing-secondary" disabled={mutation.pending} onClick={()=>setDuplicate(null)}>إلغاء</button></div></div>}
    {mutation.uncertain&&<div className="billing-gap" role="alert"><p>النتيجة غير مؤكدة. راجع سجل العمليات مع الإدارة قبل إعادة نفس الطلب. متعملش طلب جديد، ولا تغادر الصفحة قبل المراجعة.</p><label className="billing-check"><input type="checkbox" checked={retryReviewed} onChange={e=>setRetryReviewed(e.target.checked)}/>راجعت العملية وأريد إعادة نفس البيانات ونفس المعرّف</label><button type="button" className="billing-secondary" disabled={!retryReviewed||!attempt.current} onClick={()=>{const draft=attempt.current;if(draft)setReview(draft);}}>مراجعة إعادة المحاولة</button></div>}
    <form noValidate onSubmit={prepare} autoComplete="off"><fieldset disabled={busy}><legend>بيانات الدفعة</legend><div className="billing-fields">
      {fixedFamily?<label>الأسرة<input value={fixedFamily.parent_name??'أسرة بدون اسم'} readOnly/></label>:<div><label>الأسرة<select required value={family} onChange={e=>{setFamily(e.target.value);setFamilyName(e.target.selectedOptions[0]?.text??'');resetLines();}}><option value="">اختار الأسرة</option>{family&&(families.resource.status!=='ready'||!families.resource.data.families.some(f=>f.id===family))&&<option value={family}>{familyName||'أسرة بدون اسم'}</option>}{families.resource.status==='ready'&&families.resource.data.families.filter(f=>inFamilyScope(me,f)).map(f=><option key={f.id} value={f.id}>{f.parent_name??'أسرة بدون اسم'}</option>)}</select></label><Result resource={families.resource} reload={families.reload}>{p=><Pager count={familyCursors.length} next={p.next_cursor} onBack={()=>setFamilyCursors(c=>c.slice(0,-1))} onNext={c=>setFamilyCursors(old=>[...old,c])}/>}</Result></div>}
      <label>العملة<select required value={currency} onChange={e=>{setCurrency(e.target.value as Currency|'');resetLines();}}><option value="">اختار العملة</option>{CURRENCIES.map(c=><option key={c} value={c}>{c}</option>)}</select></label>
      <label>المبلغ المستلم (بالعملة المختارة)<input required dir="ltr" inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)} placeholder="0.00"/></label>
      <CairoDateField label="تاريخ الدفع (القاهرة)" required value={date} onChange={setDate}/>
      {mode==='record'?<label className="billing-full">الحساب المستلِم (نقدي، بنك، بوابة، محفظة)<select value={accountId} onChange={e=>setAccountId(e.target.value)}><option value="">الافتراضي (كاش)</option>{accounts.resource.status==='ready'&&accounts.resource.data.map(a=><option key={a.account_id} value={a.account_id}>{a.number?a.number+' '+a.label:a.label}</option>)}</select></label>:<div className="billing-full"><span className="billing-field-label">وسيلة الدفع</span><Unavailable>الـ API الحالي لا يدعم تسجيل الوسيلة.</Unavailable></div>}
    </div></fieldset><fieldset disabled={busy}><legend>توزيع الدفعة على الفواتير</legend><p className="hint">ادخل مبلغ كل تخصيص. النظام بيتحقق من الرصيد والعملة والحالة قبل الحفظ.</p>
      {!privileged&&!salesChoices&&<Unavailable>اختيار الفواتير للمبيعات لسه غير متاح. استخدم معرّف فاتورة معروف للأسرة فقط؛ بدون عرض أسعار أو أرصدة.</Unavailable>}
      {privileged&&family&&<Result resource={choices.resource} reload={choices.reload}>{p=><><Pager count={invoiceCursors.length} next={p.next_cursor} onBack={()=>setInvoiceCursors(c=>c.slice(0,-1))} onNext={c=>setInvoiceCursors(old=>[...old,c])}/>{currency&&!selectable.length&&<p className="hint">مفيش فواتير مفتوحة أو جزئية بالعملة دي في الصفحة الحالية.</p>}</>}</Result>}
      {lines.map((line,i)=><div className="billing-allocation-edit" key={line.id}>
        <label>الفاتورة {(i+1).toLocaleString('ar-EG-u-nu-latn')}{privileged||salesChoices?<select required value={line.invoice} disabled={!family||!currency} {...reasonAttrs(!family ? 'اختار الأسرة الأول.' : !currency ? 'اختار العملة الأول.' : null, 'alloc-invoice-reason')} onChange={e=>changeLine(line.id,{invoice:e.target.value})}><option value="">اختار الفاتورة</option>{line.invoice&&!selectable.some(a=>a.id===line.invoice)&&!salesChoices?.some(a=>a.id===line.invoice)&&<option value={line.invoice}>{line.invoice}</option>}{privileged?selectable.map(a=><option key={a.id} value={a.id} title={a.id}>فاتورة {a.reference ?? noInvoiceReference} · {a.due_date}</option>):salesChoices?.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select>:<input required dir="ltr" value={line.invoice} onChange={e=>changeLine(line.id,{invoice:e.target.value})} maxLength={26}/>}</label>
        <label>مبلغ التخصيص {currency||''}<input required dir="ltr" inputMode="decimal" value={line.amount} onChange={e=>changeLine(line.id,{amount:e.target.value})}/></label><button type="button" className="billing-secondary" disabled={lines.length===1} aria-label={'حذف تخصيص '+(i+1)} {...reasonAttrs(lines.length===1 ? ALLOC_MIN_REASON : null, 'alloc-min-reason')} onClick={()=>setLines(old=>old.filter(l=>l.id!==line.id))}>حذف</button>
      </div>)}
      {lines.length===1 && <DisabledReason id="alloc-min-reason">{ALLOC_MIN_REASON}</DisabledReason>}
      {(!family || !currency) && <DisabledReason id="alloc-invoice-reason">{!family ? 'اختار الأسرة الأول عشان تقدر تختار الفاتورة.' : 'اختار العملة الأول عشان تقدر تختار الفاتورة.'}</DisabledReason>}
      <button type="button" className="billing-secondary" disabled={lines.length>=50} onClick={()=>setLines(old=>[...old,{id:String(sequence.current++),invoice:'',amount:''}])}>+ إضافة تخصيص</button>
    </fieldset><div className="billing-form-footer"><div><span className="hint">المبلغ المراد تسجيله</span><div><Money amount={parseMinor(amount)} currency={currency}/></div></div><button type="submit" className="primary-action" disabled={busy}>مراجعة {mode==='record'?'الدفعة':'الطلب'}</button></div></form>
    {review&&<ConfirmDialog title={mode==='record'?'تأكيد تسجيل الدفعة':'تأكيد إرسال الطلب'} busy={mutation.pending} onCancel={()=>setReview(null)} onConfirm={()=>void send(review)} confirmLabel={mode==='record'?'تسجيل الدفعة':'إرسال الطلب'}><div className="billing-dialog"><p>تأكد من المبلغ والتخصيصات قبل المتابعة.</p><Money amount={review.amount} currency={review.currency}/><p>الأسرة: {familyName?<bdi>{familyName}</bdi>:<UnavailableInline/>}</p><AllocationList items={review.allocations} currency={review.currency} label="هيتوزع على الفواتير دي"/><p className="hint">الحالة بعد التسجيل بتتحدد وقت الحفظ.</p></div></ConfirmDialog>}
  </section>;
}
