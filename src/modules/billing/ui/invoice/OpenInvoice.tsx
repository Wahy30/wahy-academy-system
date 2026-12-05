import { useEffect, useRef, useState } from 'react';
import type { Me } from '../../../../web/api';
import { canOpenPage } from '../../../../web/access';
import { PACKAGE_LABELS } from '../../../subscriptions/keys';
import { invoiceDocument, type InvoiceDocument } from '../client';
import { loadAcademy, loadLogo } from './academy';
import { FAMILY_NAME_UNAVAILABLE_NOTE, FamilyNameUnavailableError, buildStoredInvoiceModel, invoiceFileName, NO_ACADEMY, renderInvoicePng, shareOrDownload, type AcademyInfo, type InvoiceLang } from './invoice-image';

/** فتح الفاتورة / صورة: بتتجاب من السيرفر وتتبني من السجل المخزن، وبتشتغل لأي فاتورة صادرة. المسودة بتتوضح برسالة بدل صورة. */
export function OpenInvoice({me,id,onClose,onEditDraft}:{me:Me;id:string;onClose:()=>void;onEditDraft?:(familyId:string,draftId:string)=>void}){
  const [file,setFile]=useState<{blob:Blob;name:string;url:string}|null>(null),[draft,setDraft]=useState<string|null>(null),[draftFam,setDraftFam]=useState<string|null>(null),[draftRef,setDraftRef]=useState<string|null>(null),[note,setNote]=useState('جارٍ تجهيز الفاتورة…'),[retry,setRetry]=useState(0),[lang,setLang]=useState<InvoiceLang>('ar'),[src,setSrc]=useState<{doc:Extract<InvoiceDocument,{invoice:unknown}>;academy:AcademyInfo}|null>(null),sharing=useRef(false),ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=ref.current;if(d&&!d.open)d.showModal();return()=>{if(d?.open)d.close();};},[]);
  // الجلب مرة واحدة (الفاتورة + بيانات الأكاديمية)، والرسم بيتعاد لما اللغة تتغير من غير جلب تاني.
  useEffect(()=>{const ac=new AbortController();setSrc(null);setFile(null);setDraft(null);setDraftFam(null);setDraftRef(null);setNote('جارٍ تجهيز الفاتورة…');(async()=>{try{
    const doc=await invoiceDocument(me,id,ac.signal);
    if('draft' in doc){setDraft(doc.draft.status);setDraftFam(doc.draft.family_id??null);setDraftRef(doc.draft.reference??null);setNote('');return;}
    const academy=await loadAcademy(ac.signal).catch(()=>NO_ACADEMY);
    if(!ac.signal.aborted)setSrc({doc,academy});
  }catch{if(!ac.signal.aborted)setNote('تعذر فتح الفاتورة، حاول تاني.');}})();return()=>ac.abort();},[me,id,retry]);
  useEffect(()=>{if(!src)return;let live=true,url='';setFile(null);setNote('جارٍ تجهيز الفاتورة…');(async()=>{try{
    const logo=await loadLogo(src.academy.logo_url);
    const blob=await renderInvoicePng(buildStoredInvoiceModel({...src.doc.invoice,reference:src.doc.reference,void_reason:src.doc.void_reason,returned_as_credit:src.doc.returned_as_credit,family_name:src.doc.family_name,family_name_state:src.doc.family_name_state,paid_amount:src.doc.paid_amount,credit_applied:src.doc.credit_applied,credit_note_reduction:src.doc.credit_note_reduction,remaining:src.doc.remaining,lines:src.doc.lines},PACKAGE_LABELS,{lang,academy:src.academy}),logo);
    if(!live)return;url=URL.createObjectURL(blob);setFile({blob,name:invoiceFileName(src.doc.reference ?? 'invoice','png',lang),url});setNote('');
  }catch(e){if(live)setNote(e instanceof FamilyNameUnavailableError?FAMILY_NAME_UNAVAILABLE_NOTE:e instanceof Error&&e.message==='balance unavailable'?'رصيد الفاتورة مش متاح دلوقتي، فالتصدير موقوف. حاول بعد لحظات.':'تعذر فتح الفاتورة، حاول تاني.');}})();return()=>{live=false;if(url)URL.revokeObjectURL(url);};},[src,lang,id]);
  const saveShare=async()=>{if(!file||sharing.current)return;sharing.current=true;try{const out=await shareOrDownload(file.blob,file.name);setNote(out==='shared'?'اتفتحت المشاركة. مفيش تأكيد إن الرسالة اتسلمت.':out==='downloaded'?'اتطلب تنزيل الصورة. راجع تنزيلات الجهاز وابعتها يدويًا للعميل.':'');}catch{setNote('تعذر المشاركة، حاول مرة أخرى.');}finally{sharing.current=false;}};
  const savePdf=async()=>{if(!file||sharing.current)return;sharing.current=true;try{const {pngToPdf}=await import('./invoice-pdf');const pdf=await pngToPdf(file.blob);const out=await shareOrDownload(pdf,invoiceFileName(src&&'invoice' in src.doc?(src.doc.reference ?? 'invoice'):'invoice','pdf',lang),'application/pdf');setNote(out==='shared'?'اتفتحت المشاركة. مفيش تأكيد إن الرسالة اتسلمت.':out==='downloaded'?'اتطلب تنزيل نسخة الفاتورة. راجع تنزيلات الجهاز وابعتها يدويًا للأهل.':'');}catch{setNote('تعذر تجهيز نسخة الفاتورة، حاول تاني.');}finally{sharing.current=false;}};
  return <dialog ref={ref} className="screen-dialog open-invoice" aria-label="صورة الفاتورة" onCancel={e=>{e.preventDefault();onClose();}}>
    <h3>صورة الفاتورة</h3>
    {draft===null&&<div className="screen-actions" role="group" aria-label="لغة الفاتورة">{(['en','ar'] as const).map(l=><button key={l} type="button" className={lang===l?'primary-action':'billing-secondary'} aria-pressed={lang===l} onClick={()=>setLang(l)}>{l==='en'?'English':'العربية'}</button>)}</div>}
    {draft!==null&&<p role="status">دي مسودة محفوظة. بعد ما تحفظ التعديل راجعها وبعدين أكّد الإصدار.</p>}{draft!==null&&draftRef&&<p className="hint">رقمها عند الإصدار: <bdi dir="ltr">{draftRef}</bdi></p>}
    {file&&<img className="open-invoice-image" src={file.url} alt="معاينة صورة الفاتورة" style={{maxWidth:'100%'}}/>}
    {note&&<p role="status">{note}</p>}
    <div className="screen-actions">{draft!==null&&draftFam&&onEditDraft&&me?.user&&canOpenPage(me,'issueInvoice')?<button type="button" className="primary-action" onClick={()=>onEditDraft(draftFam,id)}>فتح شاشة إصدار الفاتورة</button>:null}{draft===null&&<button type="button" className="primary-action" disabled={!file} onClick={saveShare}>حفظ ومشاركة الصورة</button>}{draft===null&&<button type="button" className="billing-secondary" disabled={!file} onClick={savePdf}>حفظ أو مشاركة نسخة للطباعة</button>}{note.startsWith('تعذر فتح')&&<button type="button" className="link" onClick={()=>setRetry(n=>n+1)}>إعادة المحاولة</button>}<button type="button" className="link" onClick={onClose}>إغلاق</button></div>
  </dialog>;
}
