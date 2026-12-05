import { useState } from 'react';
import { DataTable, EmptyState } from '../../../web/components';
import { clock12Text, formatDate, formatInstant } from '../../../web/format';
import type { LocalSide, Window, SlotResult } from './validation';
export function TimeSide({side}:{side:LocalSide|null}){return side?<>{formatDate(side.date)} <span dir="ltr">{clock12Text(side.start)} – {clock12Text(side.end)}</span>{side.end_date!==side.date&&<> · {formatDate(side.end_date)}</>} <span data-tz={side.tz}>({side.tz==='Africa/Cairo'?'بتوقيت القاهرة':'بتوقيت الأسرة'})</span></>:<>مش محدد</>;}
export function windowBounds(w:Window,duration:number,now:Date){const first=Math.max(Math.ceil(Date.parse(w.starts_at)/60_000),Math.floor(now.getTime()/60_000)+1)*60_000,last=Math.floor((Date.parse(w.ends_at)-duration*60_000)/60_000)*60_000;return {first,last};}
export function TrialSlots({result,duration,selected,busy,onSelect}:{result:SlotResult;duration:number;selected:string;busy:boolean;onSelect:(start:string)=>void}){
  const [windowId,setWindowId]=useState(''),[offset,setOffset]=useState('0');
  if(!result.bookable)return <EmptyState message="المدرس مش متاح للحجز (النشاط أو الحساب المرتبط)."/>;
  const rows=result.slots,now=new Date(),w=rows.find(r=>r.starts_at+'|'+r.ends_at===windowId);
  const bounds=w?windowBounds(w,duration,now):null;
  function choose(row:Window){const b=windowBounds(row,duration,new Date());if(b.first>b.last)return;setWindowId(row.starts_at+'|'+row.ends_at);setOffset('0');onSelect(new Date(b.first).toISOString());}
  function changeOffset(value:string){setOffset(value);const n=Number(value);if(value===''||!bounds||!Number.isInteger(n)||n<0||bounds.first+n*60_000>bounds.last){onSelect('');return;}onSelect(new Date(bounds.first+n*60_000).toISOString());}
  return <section className="trial-picker"><h3>الفترات الفاضية</h3><p className="hint">اختار فترة، وبعدها دقيقة البداية داخلها. التحقق النهائي من تعارض مواعيد الطفل والمدرس عند الحفظ.</p>
    {!rows.length?<EmptyState message="مفيش مواعيد فاضية بالمدة المطلوبة."/>:<DataTable label="الفترات الفاضية للحجز"><thead><tr><th>توقيت القاهرة</th><th>توقيت العميل</th><th>اختيار</th></tr></thead><tbody>{rows.map(row=>{const key=row.starts_at+'|'+row.ends_at,b=windowBounds(row,duration,now);return <tr key={key}><td><TimeSide side={row.cairo}/></td><td><TimeSide side={row.client}/></td><td><button type="button" className={key===windowId?'primary-action':'link'} aria-pressed={key===windowId} disabled={busy||b.first>b.last} onClick={()=>choose(row)}>اختار الفترة</button></td></tr>;})}</tbody></DataTable>}
    {bounds&&bounds.first<=bounds.last&&<label>دقائق بعد أول بداية متاحة<input type="number" min={0} max={(bounds.last-bounds.first)/60_000} step={1} disabled={busy} value={offset} onChange={e=>changeOffset(e.target.value)}/></label>}
    {selected&&<div className="note"><strong>بداية التجربة المختارة</strong><p>القاهرة: {formatInstant(selected)}</p><p>العميل: {result.client_tz?formatInstant(selected,result.client_tz):'مش محدد'}</p><p dir="ltr">UTC: {selected}</p></div>}
  </section>;
}
