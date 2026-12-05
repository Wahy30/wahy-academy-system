import { useEffect, useRef, useState } from 'react';
import { ErrorState, LoadingState } from '../../../web/components';
import { useResource } from '../../../web/useResource';
import { loadLabels } from '../../../web/labels';
import type { Me } from '../../../web/api';
import { editFamily, getFamily } from '../../families/ui/client';
import { REASONS_BY_STAGE } from '../keys';
import { canMoveCard, moveBody, moveTargets, type BoardCard, type Column, type MoveBody } from './client';
import type { StageKey } from '../../../contracts/types';

export function MoveCardDialog({me,card,columns,busy,onCancel,onMove}:{me:Me;card:BoardCard;columns:Column[];busy:boolean;onCancel:()=>void;onMove:(body:MoveBody)=>void}){
  const [target,setTarget]=useState<StageKey|''>(''),[reason,setReason]=useState(''),[note,setNote]=useState('');
  const permitted=canMoveCard(me,card);
  // Board projection has no anonymized_at; read the scoped card before allowing a move.
  const detail=useResource(permitted?card.id:null,s=>getFamily(me,card.id,s));
  const catalog=target==='lost'?'lost_reasons':target==='disqualified'?'disqualify_reasons':null;
  const reasons=useResource(permitted&&catalog?catalog:null,s=>loadLabels(catalog!,s));
  const options=reasons.resource.status==='ready'?reasons.resource.data.filter(l=>target&&(REASONS_BY_STAGE[target]??[]).includes(l.key)):[];
  const allowed=permitted&&detail.resource.status==='ready'&&editFamily(me,detail.resource.data.family);
  const body=moveBody(card,target,reason,note);
  const valid=allowed&&!!body&&(!catalog||options.some(l=>l.key===reason));
  const ref=useRef<HTMLSelectElement>(null);
  useEffect(()=>{const previous=document.activeElement;return()=>{if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();};},[]);
  useEffect(()=>{if(allowed)ref.current?.focus();},[allowed]);
  return <section className="card" aria-label="نقل بطاقة الأسرة"><h3>نقل بطاقة الأسرة</h3><p className="hint">المدفوع والمستمر بيتحددوا بالأحداث فقط.</p>
    {detail.resource.status==='loading'&&<LoadingState/>}{detail.resource.status==='error'&&<ErrorState message={detail.resource.message} retry={detail.reload}/>}
    {detail.resource.status==='ready'&&!allowed&&<ErrorState message="بطاقة الأسرة مش متاحة للتعديل."/>}
    <form noValidate className="sales-form" autoComplete="off" onSubmit={e=>{e.preventDefault();if(valid&&body&&!busy)onMove(body);}}><fieldset disabled={busy||!allowed}><div className="sales-fields">
      <label>المرحلة الجديدة<select ref={ref} required value={target} onChange={e=>{const next=moveTargets(card.stage_key).find(k=>k===e.target.value);setTarget(next??'');setReason('');}}><option value="">اختار المرحلة</option>{moveTargets(card.stage_key).map(k=><option key={k} value={k}>{columns.find(c=>c.stage_key===k)?.label??'مش معروفة'}</option>)}</select></label>
      {target==='qualified'&&<p className="hint sales-wide">العميل المؤهل: داخل السوق المستهدف، جاوب على أسئلة السن والمستوى والهدف والمنطقة الزمنية والأوقات المناسبة والإيميل، ومهتم بخدمة بنقدمها.</p>}
      {catalog&&<label>السبب<select required value={reason} onChange={e=>setReason(e.target.value)} disabled={reasons.resource.status!=='ready'}><option value="">اختار السبب</option>{options.map(l=><option key={l.key} value={l.key}>{l.label}</option>)}</select></label>}
      <label className="sales-wide">ملاحظة (اختياري)<textarea value={note} maxLength={1000} onChange={e=>setNote(e.target.value)}/><span className="hint">متكتبش اسم أو رقم تليفون أو أي بيانات شخصية هنا.</span></label>
    </div></fieldset>{reasons.resource.status==='loading'&&<LoadingState/>}{reasons.resource.status==='error'&&<ErrorState message={reasons.resource.message} retry={reasons.reload}/>}
    <div className="screen-actions"><button type="submit" className="primary-action" disabled={busy||!valid}>تأكيد النقل</button><button type="button" className="link" disabled={busy} onClick={onCancel}>إلغاء النقل</button></div></form>
  </section>;
}
