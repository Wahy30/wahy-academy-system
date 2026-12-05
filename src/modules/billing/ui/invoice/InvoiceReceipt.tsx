import { useEffect, useRef, useState, type Ref } from 'react';
import { loadAcademy, loadLogo } from './academy';
import { FAMILY_NAME_UNAVAILABLE_NOTE, FamilyNameUnavailableError, buildInvoiceImageModel, invoiceFileName, NO_ACADEMY, renderInvoicePng, shareOrDownload, type AcademyInfo, type InvoiceLang } from './invoice-image';
import { InvoicePreview } from './InvoicePreview';
import type { Facts,FamilyData,LineEdit } from './types';
export function InvoiceReceipt({id,reference,facts,data,edits,headingRef}:{id:string;reference?:string;facts:Facts;data:FamilyData;edits:Record<string,LineEdit>;headingRef?:Ref<HTMLHeadingElement>}){
  const [file,setFile]=useState<{blob:Blob;name:string}|null>(null),[note,setNote]=useState('جارٍ تجهيز الفاتورة…'),[retry,setRetry]=useState(0),[lang,setLang]=useState<InvoiceLang>('en'),[academy,setAcademy]=useState<AcademyInfo|null>(null),sharing=useRef(false);
  // F4: الملف بيتجهز قبل الضغط عشان المشاركة تتم جوه حركة المستخدم (iOS). F10: بيتلغي لو الشاشة اتقفلت.
  useEffect(()=>{const ac=new AbortController();loadAcademy(ac.signal).catch(()=>NO_ACADEMY).then(a=>{if(!ac.signal.aborted)setAcademy(a);});return()=>ac.abort();},[]);
  useEffect(()=>{if(!academy)return;let live=true;setFile(null);setNote('جارٍ تجهيز الفاتورة…');(async()=>{try{
    const logo=await loadLogo(academy.logo_url);
    const blob=await renderInvoicePng(buildInvoiceImageModel(facts,data,id,{lang,academy,reference}),logo);
    if(live){setFile({blob,name:invoiceFileName(reference ?? 'invoice','png',lang)});setNote('');}
  }catch(e){if(live)setNote(e instanceof FamilyNameUnavailableError?FAMILY_NAME_UNAVAILABLE_NOTE:'تعذر تجهيز الفاتورة، حاول مرة أخرى.');}})();return()=>{live=false;};},[facts,data,id,retry,lang,academy]);
  const saveShare=async()=>{if(!file||sharing.current)return;sharing.current=true;try{const out=await shareOrDownload(file.blob,file.name);setNote(out==='shared'?'تم فتح المشاركة. مفيش تأكيد إن الرسالة اتسلمت.':out==='downloaded'?'تم طلب تنزيل الصورة؛ راجع تنزيلات الجهاز وابعتها يدويًا للعميل.':'');}catch{setNote('تعذر المشاركة، حاول مرة أخرى.');}finally{sharing.current=false;}};
  return <section className="invoice-panel invoice-receipt"><h3 ref={headingRef} tabIndex={-1} role="status">تم إصدار الفاتورة</h3><p className="invoice-note">تم تسجيل الفاتورة؛ هذا ليس إيصال سداد. لا يمكن تعديلها بعد الإصدار. التصحيح بقيد عكسي أو إشعار دائن حسب الحالة.</p><InvoicePreview facts={facts} data={data} edits={edits}/><div role="group" aria-label="لغة الفاتورة">{(['en','ar'] as const).map(l=><button key={l} type="button" className="invoice-secondary" aria-pressed={lang===l} onClick={()=>setLang(l)}>{l==='en'?'English':'العربية'}</button>)}</div><button type="button" className="invoice-secondary" disabled={!file} onClick={saveShare}>حفظ ومشاركة</button>{note&&<p className="invoice-note" role="status">{note}{note.startsWith('تعذر تجهيز')&&<> <button type="button" className="link" onClick={()=>setRetry(r=>r+1)}>إعادة المحاولة</button></>}</p>}<p className="invoice-note">الصورة فيها بيانات خاصة بالأسرة؛ الملف المحفوظ أو المبعوت خارج تحكم النظام.</p><details><summary>رقم الفاتورة</summary>{reference?<bdi className="invoice-id" dir="ltr">{reference}</bdi>:<span className="invoice-note">غير متاح</span>}</details></section>;
}
