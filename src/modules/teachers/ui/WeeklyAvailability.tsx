import { useState, type FormEvent } from 'react';
import { ConfirmDialog, DataTable, EmptyState, ErrorState } from '../../../web/components';
import { clock12Text } from '../../../web/format';
import { orderedSlots, slotChange, slotDraft, WEEKDAYS, type Profile, type Slot, type SlotDraft } from './validation';
export function WeeklyAvailability({profile,writable,busy,onSave,onDelete}:{profile:Profile;writable:boolean;busy:boolean;onSave:(draft:SlotDraft,slot?:Slot)=>void;onDelete:(slot:Slot)=>void}){
  const [editor,setEditor]=useState<{slot?:Slot;draft:SlotDraft}|null>(null),[remove,setRemove]=useState<Slot|null>(null),[invalid,setInvalid]=useState(false);
  const slots=orderedSlots(profile.availability);
  const open=(slot?:Slot)=>{setInvalid(false);setEditor({slot,draft:slotDraft(slots,slot)});};
  const update=(key:keyof SlotDraft,value:string)=>setEditor(e=>e?{...e,draft:{...e.draft,[key]:value}}:null);
  function submit(e:FormEvent){e.preventDefault();if(!editor||!writable||busy)return;if(!slotChange(editor.draft,slots,editor.slot)){setInvalid(true);return;}onSave(editor.draft,editor.slot);}
  return <section className="card"><div className="screen-heading"><div><h3>أوقات التدريس الأسبوعية</h3><p className="hint">بداية العرض بالأحد. التوقيت: {slots[0]?.tz??'غير محدد'}</p></div>{writable&&<button className="primary-action" type="button" disabled={busy||!!editor||!!remove} onClick={()=>open()}>إضافة فترة</button>}</div>
    {slots.length===0?<EmptyState message="مفيش فترات إتاحة مسجلة."/>:<DataTable label="فترات أوقات التدريس الأسبوعية"><thead><tr><th>اليوم</th><th>من</th><th>إلى</th><th>المنطقة الزمنية</th>{writable&&<th>الإجراءات</th>}</tr></thead><tbody>{slots.map(s=><tr key={s.id}><td>{WEEKDAYS[s.weekday]}</td><td>{clock12Text(s.start_local)}</td><td>{s.end_local==='24:00'?'آخر اليوم':clock12Text(s.end_local)}</td><td dir="ltr">{s.tz}</td>{writable&&<td><button type="button" className="link" disabled={busy||!!editor||!!remove} onClick={()=>open(s)}>تعديل الفترة</button><button type="button" className="link" disabled={busy||!!editor||!!remove} onClick={()=>setRemove(s)}>حذف الفترة</button></td>}</tr>)}</tbody></DataTable>}
    {writable&&editor&&<form noValidate className="coordination-form" onSubmit={submit}><h4>{editor.slot?'تعديل فترة':'إضافة فترة'}</h4>{invalid&&<ErrorState message="راجع اليوم والأوقات والمنطقة الزمنية. مينفعش تتداخل الفترات أو تتجاوز الحد المسموح."/>}<fieldset disabled={busy}>
      <label>اليوم<select required value={editor.draft.weekday} onChange={e=>update('weekday',e.target.value)}><option value="">اختار</option>{WEEKDAYS.map((d,i)=><option key={i} value={String(i)}>{d}</option>)}</select></label>
      <label>بداية الفترة<input required type="time" step={60} dir="ltr" value={editor.draft.start_local} onChange={e=>update('start_local',e.target.value)}/></label>
      <label>نهاية الفترة<input required type="text" dir="ltr" placeholder="HH:MM" maxLength={5} value={editor.draft.end_local} onChange={e=>update('end_local',e.target.value)}/></label>
      <label>المنطقة الزمنية<input required dir="ltr" maxLength={64} value={editor.draft.tz} readOnly={slots.some(s=>s.id!==editor.slot?.id)} onChange={e=>update('tz',e.target.value)}/></label>
      <p className="hint">{editor.slot?'التعديل لفترة واحدة بس. تغيير الفترة لتعدّي نص الليل مش مدعوم.':'الفترة اللي بتعدي نص الليل بتتقسم تلقائيًا على يومين. اكتب 12:00 ص للإشارة لنهاية اليوم. في خانة «إلى» معناها بداية اليوم نفسه.'}</p>
    </fieldset><div className="screen-actions"><button type="submit" className="primary-action" disabled={busy}>حفظ الفترة</button><button type="button" className="link" disabled={busy} onClick={()=>setEditor(null)}>رجوع</button></div></form>}
    {writable&&remove&&<ConfirmDialog title="حذف فترة أوقات التدريس المتاحة" busy={busy} onCancel={()=>setRemove(null)} onConfirm={()=>onDelete(remove)} confirmLabel="تأكيد الحذف"><p>الحذف ممكن يترفض لو الفترة مرتبطة بتجارب أو حصص أو جداول محجوزة.</p></ConfirmDialog>}
  </section>;
}
