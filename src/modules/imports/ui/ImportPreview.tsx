import { useState } from 'react';
import { LIMITS, KINDS } from './mapping-model';
import { KIND_LABELS } from './MappingEditor';
import type { Preview } from './normalize';
import { safeError } from './import-client';
const labels:Record<string,string>={required:'قيمة مطلوبة',invalid_value:'قيمة مش صالحة',invalid_enum:'مفتاح مش معتمد',invalid_reference:'مرجع مش صالح',invalid_amount:'مبلغ مش صالح',invalid_date:'تاريخ مش صالح أو مش واضح',invalid_list:'قائمة مش صالحة',invalid_schedule:'مواعيد مش صالحة',invalid_phone:'تليفون مش صالح أو مش نص',duplicate_phone:'تليفون مكرر',body_limit:'حجم الصف أكبر من المسموح',dependency_failed:'المرجع مش صالح',layout_changed:'شكل الملف اتغير',unknown_field:'حقل مش معتمد',ambiguous_mapping:'ربط ملتبس',required_mapping:'ربط الحقول المطلوبة ناقص',exclusive_reference:'اختار مرجع واحد فقط',conversion_required:'حدد طريقة التحويل',workbook_limit:'عدد الصفوف أكبر من الحد المسموح',workbook_empty:'الملف مفيهوش صفوف بيانات. ضيف صفوف تحت صف العناوين وجرب تاني.'};
export function issueLabel(code:string){return labels[code]??safeError(new Error(code));}
const fieldLabels:Record<string,string>={workbook:'الملف',mapping:'ربط الحقول',row:'الصف',row_number:'رقم الصف'};
export function fieldLabel(field:string){return fieldLabels[field]??(KIND_LABELS as Record<string,string>)[field]??field;}
export function ImportPreview({preview,confirmed,onConfirm,allowRejected,onAllow}:{preview:Preview;confirmed:boolean;onConfirm:(v:boolean)=>void;allowRejected:boolean;onAllow:(v:boolean)=>void}){
  const [page,setPage]=useState(0),bad=preview.rows.filter(r=>r.issues.length).length;
  const pages=Math.max(1,Math.ceil(preview.rows.length/LIMITS.preview)),p=Math.min(page,pages-1);
  return <section className="card"><h3>3. المعاينة</h3><p>الإجمالي: {preview.rows.length} · صالح مبدئيًا: {preview.rows.length-bad} · به أخطاء: {bad}</p>
  <p className="hint">التحقق المحلي مش ضمان قبول السيستم. القيم ظاهرة هنا للمراجعة بس. أخطاء التقرير مش بتعرض القيم.</p>
  {preview.issues.map((i,n)=><p className="error" key={n}>{fieldLabel(i.field)}: {issueLabel(i.code)}</p>)}
  <div className="import-scroll"><table><thead><tr><th>النوع</th><th>الصف</th><th>القيم المحولة</th><th>الأخطاء</th></tr></thead><tbody>{preview.rows.slice(p*LIMITS.preview,(p+1)*LIMITS.preview).map(r=><tr key={r.kind+':'+r.row_number}><td>{KIND_LABELS[r.kind]}</td><td>{r.row_number}</td><td><dl>{Object.entries(r.cells).map(([k,v])=><div key={k}><dt><code>{k}</code></dt><dd>{typeof v==='string'?v:JSON.stringify(v)}</dd></div>)}</dl></td><td>{r.issues.length?r.issues.map((i,n)=><div key={n} className="error">{fieldLabel(i.field)}: {issueLabel(i.code)}</div>):'صالح مبدئيًا'}</td></tr>)}</tbody></table></div>
  <div className="import-actions"><button disabled={!p} onClick={()=>setPage(p-1)}>السابق</button><span>{p+1} / {pages}</span><button disabled={p+1>=pages} onClick={()=>setPage(p+1)}>التالي</button></div>
  {bad>0&&<label className="import-check"><input type="checkbox" checked={allowRejected} onChange={e=>onAllow(e.target.checked)}/> استيراد الصالح وتسجيل الباقي كمرفوض</label>}
  <label className="import-check"><input type="checkbox" checked={confirmed} disabled={!!preview.issues.length||!preview.rows.length||(bad>0&&!allowRejected)} onChange={e=>onConfirm(e.target.checked)}/> راجعت الربط والمعاينة وأوافق على إرسال الصفوف</label>
  </section>;
}
