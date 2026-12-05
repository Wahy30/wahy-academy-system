import { useEffect, useRef, useState } from 'react';
import { errorText, type Me } from '../../../../web/api';
import { canReturn, invoiceDocument, returnToDraft, type InvoiceDocument } from '../client';

/**
 * إرجاع الفاتورة لمسودة — قرار أحمد 4 Dec 2026 (رِلي المنسق 2:43 ص، بند 7): مسار الإلغاء المباشر القديم اتشال من
 * الواجهة (كان بيوعد بعكس الدفعات تلقائيًا). المسار المعتمد (Option A): عكس الدفعة من «المدينون المتأخرون» ←
 * إرجاع الفاتورة لمسودة من هنا ← إلغاء المسودة البديلة. السيرفر لسه بيحرس على الرصيد المطبق/الإشعار الدائن.
 */
export function InvoiceLifecycle({me,id,onClose,onChanged,onEditDraft}:{me:Me;id:string;onClose:()=>void;onChanged?:()=>void;onEditDraft?:(familyId:string,draftId:string)=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  const [doc,setDoc]=useState<Extract<InvoiceDocument,{invoice:unknown}>|null>(null),[status,setStatus]=useState<string|null>(null),[loadError,setLoadError]=useState<string|null>(null),[note,setNote]=useState('');
  const [retOpen,setRetOpen]=useState(false),[retReason,setRetReason]=useState(''),[retBusy,setRetBusy]=useState(false);
  useEffect(()=>{const d=ref.current;if(d&&!d.open)d.showModal();return()=>{if(d?.open)d.close();};},[]);
  useEffect(()=>{const ac=new AbortController();setDoc(null);setStatus(null);setLoadError(null);(async()=>{try{
    const r=await invoiceDocument(me,id,ac.signal);
    if(ac.signal.aborted)return;
    if('draft' in r){setStatus(r.draft.status);return;}
    setDoc(r);
  }catch(e){if(!ac.signal.aborted)setLoadError(errorText(e));}})();return()=>ac.abort();},[me,id]);
  // Gemini 35: الرصيد المطبق والإشعار الدائن جزء من «عليه فلوس» — فاتورة اتسددت من الرصيد ممنوع إرجاعها من هنا.
  const hasCredit=(doc?.credit_applied??0)>0||(doc?.credit_note_reduction??0)>0;
  const hasPay=(doc?.paid_amount??0)>0||hasCredit;
  const ready=doc!==null&&status===null;
  const canReturnNow=ready&&canReturn(me)&&doc!.invoice.status!=='void'&&typeof doc!.paid_amount==='number'&&!hasPay;
  const doReturn=async()=>{if(retBusy||retReason.trim().length<3)return;setRetBusy(true);try{
    const r=await returnToDraft(me,id,retReason.trim());
    setRetOpen(false);
    if(doc&&onEditDraft){onEditDraft(doc.invoice.family_id,r.draft_id);return;}
    setNote('الفاتورة رجعت لمسودة.');onChanged?.();
  }catch(e){setNote(errorText(e));}finally{setRetBusy(false);}};
  return <dialog ref={ref} className="screen-dialog open-invoice" aria-label="إرجاع الفاتورة لمسودة" onCancel={e=>{e.preventDefault();onClose();}}>
    <h3>إرجاع الفاتورة لمسودة</h3>
    {status!==null&&<p role="status">دي مسودة، مش فاتورة صادرة — مفيش حاجة تترجع من هنا.</p>}
    {loadError&&<p role="alert" className="billing-notice">{loadError}</p>}
    {ready&&!canReturnNow&&<p className="hint">مفيش إجراء متاح للفاتورة دي بحسابك الحالي{hasCredit?'، لأن اتطبق عليها رصيد من الأسرة':''}{hasPay&&!hasCredit?'، لأن عليها دفعات مسجلة':''}.</p>}
    {canReturnNow&&(retOpen?<div className="screen-actions open-invoice-void" role="group" aria-label="إرجاع الفاتورة لمسودة"><label>سبب الإرجاع (من 3 لـ300 حرف — هيظهر في سجل التغييرات)<input value={retReason} onChange={e=>setRetReason(e.target.value)}/></label><button type="button" className="billing-danger" disabled={retReason.trim().length<3||retBusy} onClick={doReturn}>تأكيد الإرجاع لمسودة</button><button type="button" className="link" onClick={()=>setRetOpen(false)}>تراجع</button></div>:<p className="open-invoice-void"><button type="button" className="link" onClick={()=>setRetOpen(true)}>إرجاع لمسودة</button></p>)}
    {hasPay&&!hasCredit&&<p className="hint" data-pay-block>الفاتورة عليها دفعات مسجلة. اعكس الدفعة الأول من «المدينون المتأخرون» ← «عكس دفعة»، وبعدها ارجع الفاتورة لمسودة من هنا.</p>}
    {hasCredit&&<p className="hint" data-void-credit>مينفعش ترجع الفاتورة لمسودة، لأن اتطبق عليها رصيد من الأسرة. عكس تطبيق الرصيد مش متاح حاليًا.</p>}
    {note&&<p role="status" className="billing-notice">{note}</p>}
    <div className="screen-actions"><button type="button" className="link" onClick={onClose}>إغلاق</button></div>
  </dialog>;
}
