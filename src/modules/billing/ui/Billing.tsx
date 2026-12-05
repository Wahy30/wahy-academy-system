import './billing.css';
import { useEffect, useState } from 'react';
import type { Me } from '../../../web/api';
import { accessKey } from '../../../web/access';
import { EmptyState, PageHeader } from '../../../web/components';
import { formatDate, formatInstant } from '../../../web/format';
import { useResource } from '../../../web/useResource';
import { listFamilies, readFamilies, inFamilyScope } from '../../families/ui/client';
import { validId, billingGaps, canRecord, canRequest, canReturn, payments, readBilling, admin, type Invoice, type Mode } from './client';
import { AllocationList, Badge, Money, Pager, RecordPaymentNote, Result, ResponsiveRows, ReturnedVoidNote, SettlementBadge, Unavailable, UnavailableInline, noInvoiceReference, statusLabels } from './parts';
import { InvoicePageScreen } from './invoice/InvoicePageScreen';
import { InvoiceLifecycle } from './invoice/InvoiceLifecycle';
import { PaymentForm } from './PaymentForm';
import { PaymentRequests } from './PaymentRequests';
import { InvoiceList } from './InvoiceList';
type Tab='invoices'|'payments'|'requests';
const tabOf=(v?:string):Tab=>v==='payments'?'payments':v==='requests'?'requests':'invoices';
export function Billing({me,initialInvoiceId,initialTab,onOpenDraftEditor,onOpenInvoice}:{me:Me;initialInvoiceId?:string;initialTab?:string;onOpenDraftEditor?:(familyId:string,draftId?:string)=>void;onOpenInvoice?:(invoiceId:string)=>void}){
  if(!readBilling(me))return <p role="alert">الصفحة مش متاحة لحسابك.</p>;
  return <Screen key={me.user.id+accessKey(me)} me={me} initialInvoiceId={initialInvoiceId} initialTab={initialTab} onOpenDraftEditor={onOpenDraftEditor} onOpenInvoice={onOpenInvoice}/>;
}
function Screen({me,initialInvoiceId,initialTab,onOpenDraftEditor,onOpenInvoice}:{me:Me;initialInvoiceId?:string;initialTab?:string;onOpenDraftEditor?:(familyId:string,draftId?:string)=>void;onOpenInvoice?:(invoiceId:string)=>void}){
  const [tab,setTab]=useState<Tab>(tabOf(initialTab)),[cursors,setCursors]=useState<string[]>([]),[detail,setDetail]=useState<string|null>(null),[form,setForm]=useState<{mode:Mode;invoice?:Invoice}|null>(null),[revision,setRevision]=useState(0),[lifecycleId,setLifecycleId]=useState<string|null>(null),[openId,setOpenIdState]=useState<string|null>(initialInvoiceId&&validId(initialInvoiceId)?initialInvoiceId:null);
  // الرابط #/billing/<id> بيفتح صورة الفاتورة مباشرة (الريفرش والرجوع بيشتغلوا)
  const setOpenId=(id:string|null)=>{setOpenIdState(id);const h=id?'#/billing/'+encodeURIComponent(id):'#/billing';if(window.location.hash!==h)window.history.replaceState(window.history.state,'',h);};
  // تابات القسم في الشريط العلوي هي المصدر الوحيد للتبديل بين الفواتير/المدفوعات/طلبات الدفع
  useEffect(()=>{const t=tabOf(initialTab);setTab(prev=>{if(prev===t)return prev;setCursors([]);setDetail(null);return t;});},[initialTab]);
  const familyPage=useResource(readFamilies(me)?'billing-families':null,s=>listFamilies(me,{stage:'',phone:''},s));
  // اسم الأسرة: المخزن في سجل الفاتورة أولًا (الدليل أول صفحة بس)، وبعدين حالة الـ API: مخفي بطلب صاحبه (erased) ≠ أسرة بدون اسم (unnamed) ≠ غير متاح (الدليل لسه ما اتحمّلش أو الأسرة مش فيه).
  const name=(id:string,fromRow?:string|null,state?:string|null)=>{const t=fromRow?.trim();if(t)return t==='[REDACTED]'?'مخفي بطلب صاحبه':t;if(state==='erased')return'مخفي بطلب صاحبه';if(state==='unnamed')return'أسرة بدون اسم';if(familyPage.resource.status!=='ready')return'مش متاح';const f=familyPage.resource.data.families.find(f=>f.id===id&&inFamilyScope(me,f));return f?f.parent_name?.trim()||'أسرة بدون اسم':'مش متاح';};
  const paymentPage=useResource(tab==='payments'&&!form?JSON.stringify([cursors,revision]):null,s=>payments(me,s,cursors.at(-1)));
  // طلب أحمد 2:20 ص: اسم/رقم الفاتورة نفسه لينك بينفتح — مسودة ← شاشة الإصدار للتعديل، صادرة ← صورة الفاتورة
  const openDraftEditor=(fam:string,draft?:string)=>{setOpenId(null);onOpenDraftEditor?.(fam,draft);};
  function change(){setRevision(v=>v+1);}
  return <section className="billing-screen" dir="rtl"><PageHeader title="فواتير الأسر"><p className="billing-intro">إدارة مستحقات الأسر والدفعات المسجلة ومراجعة الطلبات.</p></PageHeader>
    {form?<PaymentForm me={me} mode={form.mode} initialInvoice={form.invoice} onSaved={change} onClose={()=>{setForm(null);change();}}/>:<>      <section className="billing-panel">{!openId&&<header className="billing-panel-heading billing-list-heading"><div><h3>{tab==='invoices'?'سجل الفواتير':tab==='payments'?'سجل المدفوعات':'مراجعة طلبات الدفع'}</h3><p className="hint">{tab==='invoices'?'تابع حالة كل فاتورة واستحقاقها.':tab==='payments'?'دفعات مسجلة فعلًا. كل عملة معروضة لوحدها.':'الطلب المعلق مش دفعة مؤكدة ولا إيراد.'}</p></div>{tab==='payments'&&<button type="button" className="billing-secondary" onClick={paymentPage.reload}>تحديث</button>}</header>}
      {/* صفحة المدفوعات: مفيش فيها زر «تسجيل دفعة» لحساب مش من المالك/الإدارة — السطر بيقول السبب بدل ما الاختفاء يبقى صامت. */}
      {tab==='payments'&&!canRecord(me)&&<RecordPaymentNote/>}
      {tab==='invoices'&&(openId
        ? <InvoicePageScreen me={me} id={openId} onClose={()=>setOpenId(null)} onEditDraft={onOpenDraftEditor?openDraftEditor:undefined} onRecordPayment={v=>setForm({mode:'record',invoice:v as unknown as Invoice})} onIssued={onOpenInvoice}/>
        : <><InvoiceList me={me} revision={revision} name={name} onOpenInvoice={id=>setOpenId(id)} onEditDraft={openDraftEditor} onRecordPayment={i=>setForm({mode:'record',invoice:i})} onNewPayment={()=>setForm({mode:'record'})} onReturnToDraft={id=>setLifecycleId(id)} onRequestPayment={()=>setForm({mode:'request'})} canRequestPayment={canRequest(me)}/>{lifecycleId&&<InvoiceLifecycle me={me} id={lifecycleId} onClose={()=>setLifecycleId(null)} onChanged={()=>{setLifecycleId(null);change();}} onEditDraft={onOpenDraftEditor?openDraftEditor:undefined}/>}</>)}
      {tab==='payments'&&<><Result resource={paymentPage.resource} reload={paymentPage.reload}>{p=><>{!p.rows.length?<EmptyState message="مفيش دفعات مسجلة."/>:<><ResponsiveRows label="المدفوعات" headingLabel="الأسرة" columns={['رقم الدفعة','المبلغ','تاريخ الدفع (القاهرة)','النوع']} actionLabel="التخصيص" rows={p.rows.map(r=>({id:r.id,familyId:r.family_id,heading:<span className="billing-family">{name(r.family_id,r.family_name,r.family_name_state)}</span>,values:[r.reference?<bdi className="billing-id" dir="ltr">{r.reference}</bdi>:<UnavailableInline/>,<Money amount={r.amount} currency={r.currency}/>,formatInstant(r.paid_at,undefined,'لسه ما اتدفعتش'),r.kind==='refund'?'مرتجع':'دفعة'],action:<button type="button" className="billing-secondary" aria-expanded={detail===r.id} onClick={()=>setDetail(detail===r.id?null:r.id)}>عرض التخصيص</button>}))}/><p className="billing-table-note">وسيلة الدفع مش مسجلة في النظام؛ الدفعة بتتسجل في الدفاتر من حساب القبض.</p></>}{p.rows.filter(r=>r.id===detail).map(r=>{const a=billingGaps.historicalAllocations(r);return <section className="billing-detail" key={r.id}><h3>تخصيص الدفعة {r.reference?<bdi className="billing-id" dir="ltr">{r.reference}</bdi>:null}</h3><Money amount={r.amount} currency={r.currency}/>{a===null?<Unavailable>تفاصيل تخصيص الدفعات السابقة مش متاحة حاليًا.</Unavailable>:<AllocationList items={a} currency={r.currency}/>}</section>;})}<Pager count={cursors.length} next={p.next_cursor} onBack={()=>{setDetail(null);setCursors(c=>c.slice(0,-1));}} onNext={c=>{setDetail(null);setCursors(old=>[...old,c]);}}/></>}</Result></>}
      {tab==='requests'&&admin(me)&&<PaymentRequests me={me} familyName={name} onChanged={change}/>}
      </section></>}
  </section>;
}

export { ReturnedVoidNote };
